import * as THREE from 'three';
import type { ColorGradePreset } from './types';

/**
 * Custom Atmospheric Scattering Sky Dome Shader (Rayleigh + Mie + solar aureole +
 * drifting procedural fBm clouds + twilight stars).
 */
export function createSkyDome(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(560, 48, 28);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.4, 0.55, 0.6).normalize() },
      uTime: { value: 0 },
      uScattering: { value: 1.0 },
      uNightFactor: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uScattering;
      uniform float uNightFactor;
      varying vec3 vWorldDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.05;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float elev = max(dir.y, 0.0);
        float sunElev = uSunDir.y;

        // Rayleigh day/sunset/night sky gradient
        float sunsetT = clamp(1.0 - abs(sunElev - 0.14) * 3.1, 0.0, 1.0);
        vec3 dayZenith = vec3(0.16, 0.39, 0.72);
        vec3 dayHorizon = vec3(0.68, 0.80, 0.90);
        vec3 sunsetZenith = vec3(0.24, 0.27, 0.52);
        vec3 sunsetHorizon = vec3(0.98, 0.54, 0.28);
        vec3 nightZenith = vec3(0.02, 0.04, 0.09);
        vec3 nightHorizon = vec3(0.06, 0.10, 0.17);

        vec3 zenith = mix(dayZenith, sunsetZenith, sunsetT);
        vec3 horizon = mix(dayHorizon, sunsetHorizon, sunsetT);
        zenith = mix(zenith, nightZenith, uNightFactor);
        horizon = mix(horizon, nightHorizon, uNightFactor);

        // Exponential optical depth approximation
        float scatterCurve = pow(1.0 - elev, mix(1.0, 2.9, uScattering));
        vec3 sky = mix(zenith, horizon, scatterCurve);

        // Mie forward scattering aureole around sun
        float mu = max(dot(dir, normalize(uSunDir)), 0.0);
        float mie = pow(mu, 10.0) * 0.45 + pow(mu, 180.0) * 1.4;
        float sunDisk = smoothstep(0.9985, 0.9994, mu);
        vec3 sunColor = mix(vec3(1.0, 0.65, 0.32), vec3(1.0, 0.96, 0.86), clamp(sunElev * 2.2, 0.0, 1.0));
        sky += sunColor * (mie * 0.55 + sunDisk * 2.2) * (1.0 - uNightFactor * 0.92) * uScattering;

        // Soft night moon disk
        vec3 moonDir = -normalize(uSunDir);
        float moonDot = max(dot(dir, moonDir), 0.0);
        float moonDisk = smoothstep(0.9986, 0.9993, moonDot);
        sky += vec3(0.75, 0.85, 1.0) * (moonDisk * 1.4 + pow(moonDot, 40.0) * 0.22) * uNightFactor;

        // Procedural starfield on clear night sky
        if (uNightFactor > 0.1 && dir.y > 0.02) {
          vec2 starUv = dir.xz / (dir.y + 0.18) * 95.0;
          float s = hash(floor(starUv));
          float twinkle = 0.65 + 0.35 * sin(uTime * 2.1 + s * 60.0);
          float star = smoothstep(0.9965, 0.9998, s) * twinkle * smoothstep(0.02, 0.28, dir.y);
          sky += vec3(0.85, 0.92, 1.0) * star * uNightFactor * 1.15;
        }

        // Drifting fBm cloud layer
        if (dir.y > 0.015) {
          vec2 cloudUv = dir.xz / (dir.y + 0.22) * 1.45 + vec2(uTime * 0.012, uTime * 0.004);
          float cl = fbm(cloudUv);
          float clMask = smoothstep(0.47, 0.78, cl) * smoothstep(0.015, 0.18, dir.y);
          vec3 cloudLit = mix(vec3(0.96, 0.97, 0.98), sunColor * 1.15, sunsetT * 0.7 + pow(mu, 4.0) * 0.3);
          vec3 cloudShadow = mix(vec3(0.48, 0.56, 0.66), vec3(0.32, 0.26, 0.36), sunsetT);
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.45, 0.85, cl));
          cloudCol = mix(cloudCol, vec3(0.09, 0.12, 0.18), uNightFactor * 0.88);
          sky = mix(sky, cloudCol, clMask * 0.62);
        }

        // Subtle below-horizon ground haze
        if (dir.y < 0.0) {
          sky = mix(horizon, horizon * 0.42, clamp(-dir.y * 3.0, 0.0, 1.0));
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.name = 'SkyDome';
  return mesh;
}

export interface GradeParams {
  lift: THREE.Vector3;
  gamma: THREE.Vector3;
  gain: THREE.Vector3;
  saturation: number;
  contrast: number;
  vignette: number;
}

export const COLOR_GRADE_PRESETS: Record<ColorGradePreset, GradeParams> = {
  natural: {
    lift: new THREE.Vector3(0.0, 0.0, 0.005),
    gamma: new THREE.Vector3(1.0, 1.01, 1.0),
    gain: new THREE.Vector3(1.02, 1.01, 0.98),
    saturation: 1.08,
    contrast: 1.05,
    vignette: 0.26,
  },
  golden: {
    lift: new THREE.Vector3(0.015, 0.005, -0.012),
    gamma: new THREE.Vector3(1.06, 1.01, 0.92),
    gain: new THREE.Vector3(1.12, 1.02, 0.86),
    saturation: 1.22,
    contrast: 1.1,
    vignette: 0.34,
  },
  mountain: {
    lift: new THREE.Vector3(-0.012, 0.0, 0.022),
    gamma: new THREE.Vector3(0.95, 1.0, 1.07),
    gain: new THREE.Vector3(0.92, 0.99, 1.1),
    saturation: 0.94,
    contrast: 1.09,
    vignette: 0.3,
  },
  cinema: {
    lift: new THREE.Vector3(-0.015, 0.005, 0.024),
    gamma: new THREE.Vector3(1.01, 1.0, 0.99),
    gain: new THREE.Vector3(1.1, 1.01, 0.91),
    saturation: 1.12,
    contrast: 1.16,
    vignette: 0.42,
  },
  moonlight: {
    lift: new THREE.Vector3(-0.02, -0.008, 0.028),
    gamma: new THREE.Vector3(0.86, 0.96, 1.14),
    gain: new THREE.Vector3(0.82, 0.94, 1.16),
    saturation: 0.72,
    contrast: 1.14,
    vignette: 0.48,
  },
};

/**
 * Custom Post-Processing Color Grading ShaderPass (Lift/Gamma/Gain, Saturation,
 * Contrast, Subtle Film Grain, Radial Vignette, and hurt flash).
 */
export const ColorGradingShader = {
  uniforms: {
    tDiffuse: { value: null },
    uLift: { value: new THREE.Vector3(0, 0, 0) },
    uGamma: { value: new THREE.Vector3(1, 1, 1) },
    uGain: { value: new THREE.Vector3(1, 1, 1) },
    uSaturation: { value: 1.08 },
    uContrast: { value: 1.05 },
    uVignette: { value: 0.26 },
    uHurt: { value: 0.0 },
    uTime: { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 uLift;
    uniform vec3 uGamma;
    uniform vec3 uGain;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uVignette;
    uniform float uHurt;
    uniform float uTime;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;

      // Lift / Gamma / Gain film color grading
      col = max(col + uLift * (1.0 - col), 0.0);
      col = pow(max(col, vec3(0.0001)), 1.0 / max(uGamma, vec3(0.1)));
      col *= uGain;

      // Contrast around neutral midpoint
      col = (col - 0.5) * uContrast + 0.5;

      // Saturation
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);

      // Filmic radial vignette
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * uVignette * 2.15;
      col *= clamp(vig, 0.35, 1.0);

      // Subtle hurt vignette pulse
      if (uHurt > 0.01) {
        float hEdge = smoothstep(0.18, 0.72, length(d));
        col = mix(col, vec3(0.75, 0.08, 0.06), hEdge * uHurt * 0.65);
      }

      // Extremely subtle analog film grain
      float grain = (rand(vUv * 480.0 + fract(uTime)) - 0.5) * 0.014;
      col += grain;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a);
    }
  `,
};

/**
 * Shared Gerstner wave parameters so GPU vertex displacement and CPU buoyancy
 * physics match exactly across the alpine lake surface.
 */
export interface GerstnerWaveDef {
  dirX: number;
  dirZ: number;
  steepness: number;
  wavelength: number;
  speed: number;
}

export const GERSTNER_WAVES: GerstnerWaveDef[] = [
  { dirX: 0.86, dirZ: 0.51, steepness: 0.24, wavelength: 9.2, speed: 1.35 },
  { dirX: -0.45, dirZ: 0.89, steepness: 0.19, wavelength: 5.8, speed: 1.65 },
  { dirX: 0.22, dirZ: -0.97, steepness: 0.14, wavelength: 3.4, speed: 1.95 },
  { dirX: -0.92, dirZ: -0.39, steepness: 0.11, wavelength: 2.3, speed: 2.25 },
];

export function sampleGerstnerSurface(
  x: number,
  z: number,
  time: number,
  ampScale = 1.0,
  outNormal?: THREE.Vector3,
): number {
  let height = 0;
  let dHx = 0;
  let dHz = 0;
  for (let i = 0; i < GERSTNER_WAVES.length; i++) {
    const w = GERSTNER_WAVES[i];
    const len = Math.hypot(w.dirX, w.dirZ);
    const dx = w.dirX / len;
    const dz = w.dirZ / len;
    const k = (Math.PI * 2) / w.wavelength;
    const a = (w.steepness / k) * ampScale * 0.42;
    const f = k * (dx * x + dz * z) - w.speed * time;
    height += a * Math.sin(f);
    const cosF = a * k * Math.cos(f);
    dHx += dx * cosF;
    dHz += dz * cosF;
  }
  if (outNormal) {
    outNormal.set(-dHx, 1, -dHz).normalize();
  }
  return height;
}

/**
 * Custom animated mountain lake water shader with true multi-component Gerstner
 * wave vertex displacement, analytical wave normals, Fresnel sky reflection,
 * dual-scrolling micro normal ripples, specular sun glint, and crest/shore foam.
 */
export function createWaterSurface(waterNormal: THREE.DataTexture, radius = 23): THREE.Mesh {
  const geo = new THREE.CircleGeometry(radius, 80);
  // Radial subdivision via plane clipped to circular mask for smooth interior Gerstner waves
  geo.dispose();
  const gridGeo = new THREE.PlaneGeometry(radius * 2, radius * 2, 72, 72);
  gridGeo.rotateX(-Math.PI / 2);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uWaveAmp: { value: 1.0 },
      uRadius: { value: radius },
      uNormalMap: { value: waterNormal },
      uSunDir: { value: new THREE.Vector3(0.4, 0.55, 0.6).normalize() },
      uSunColor: { value: new THREE.Color('#fff2d6') },
      uSkyColor: { value: new THREE.Color('#7ca8c9') },
      uDeepColor: { value: new THREE.Color('#133a44') },
      uShallowColor: { value: new THREE.Color('#2d6b70') },
      uFogColor: { value: new THREE.Color('#9ab4c2') },
      uFogDensity: { value: 0.0085 },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uWaveAmp;
      uniform float uRadius;
      varying vec3 vWorldPos;
      varying vec3 vGerstnerNormal;
      varying float vCrest;
      varying float vRadial;
      varying float vFogDepth;

      void gerstner(vec2 dir, float steepness, float wavelength, float speed, vec2 xz, inout vec3 disp, inout vec3 tangent, inout vec3 bitangent) {
        vec2 d = normalize(dir);
        float k = 6.2831853 / wavelength;
        float a = (steepness / k) * uWaveAmp * 0.42;
        float f = k * dot(d, xz) - speed * uTime;
        float sinF = sin(f);
        float cosF = cos(f);

        disp.x += d.x * a * cosF;
        disp.y += a * sinF;
        disp.z += d.y * a * cosF;

        tangent += vec3(
          -d.x * d.x * (steepness * 0.42 * uWaveAmp * sinF),
          d.x * (steepness * 0.42 * uWaveAmp * cosF),
          -d.x * d.y * (steepness * 0.42 * uWaveAmp * sinF)
        );
        bitangent += vec3(
          -d.x * d.y * (steepness * 0.42 * uWaveAmp * sinF),
          d.y * (steepness * 0.42 * uWaveAmp * cosF),
          -d.y * d.y * (steepness * 0.42 * uWaveAmp * sinF)
        );
      }

      void main() {
        vec3 p = position;
        float r = length(p.xz) / max(uRadius, 1.0);
        vRadial = r;
        float edgeAtten = 1.0 - smoothstep(0.72, 1.02, r);

        vec4 wpBase = modelMatrix * vec4(p, 1.0);
        vec3 disp = vec3(0.0);
        vec3 tang = vec3(1.0, 0.0, 0.0);
        vec3 bitang = vec3(0.0, 0.0, 1.0);

        gerstner(vec2(0.86, 0.51), 0.24, 9.2, 1.35, wpBase.xz, disp, tang, bitang);
        gerstner(vec2(-0.45, 0.89), 0.19, 5.8, 1.65, wpBase.xz, disp, tang, bitang);
        gerstner(vec2(0.22, -0.97), 0.14, 3.4, 1.95, wpBase.xz, disp, tang, bitang);
        gerstner(vec2(-0.92, -0.39), 0.11, 2.3, 2.25, wpBase.xz, disp, tang, bitang);

        p += disp * edgeAtten;
        vCrest = clamp(disp.y * edgeAtten * 2.2 + 0.12, 0.0, 1.0);
        vGerstnerNormal = normalize(cross(bitang, tang));

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uNormalMap;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec3 vGerstnerNormal;
      varying float vCrest;
      varying float vRadial;
      varying float vFogDepth;

      void main() {
        if (vRadial > 1.02) discard;

        vec2 uv1 = vWorldPos.xz * 0.12 + vec2(uTime * 0.024, uTime * 0.015);
        vec2 uv2 = vWorldPos.xz * 0.21 - vec2(uTime * 0.018, -uTime * 0.022);
        vec3 n1 = texture2D(uNormalMap, uv1).rgb * 2.0 - 1.0;
        vec3 n2 = texture2D(uNormalMap, uv2).rgb * 2.0 - 1.0;
        vec3 micro = vec3((n1.x + n2.x) * 0.26, 0.0, (n1.y + n2.y) * 0.26);
        vec3 normal = normalize(vGerstnerNormal + micro);

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.2);

        vec3 waterBase = mix(uDeepColor, uShallowColor, smoothstep(0.32, 0.88, vRadial));
        vec3 col = mix(waterBase, uSkyColor, clamp(fresnel * 0.88 + 0.14, 0.0, 0.94));

        // Subsurface teal-emerald glow on backlit Gerstner wave crests
        float sss = pow(max(dot(viewDir, -normalize(uSunDir)), 0.0), 3.0) * vCrest;
        col += vec3(0.08, 0.34, 0.32) * sss * 0.7;

        // Crisp sun specular sparkle
        vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
        float spec = pow(max(dot(normal, halfVec), 0.0), 180.0);
        col += uSunColor * spec * 1.85;

        // Gerstner crest whitecaps + shoreline foam shimmer
        float crestFoam = smoothstep(0.62, 0.95, vCrest) * 0.38;
        float shoreFoam = smoothstep(0.76, 0.95, vRadial) *
          (0.35 + 0.65 * sin(vRadial * 32.0 - uTime * 2.4 + n1.x * 3.0)) * 0.34;
        col = mix(col, vec3(0.91, 0.95, 0.97), clamp(crestFoam + shoreFoam, 0.0, 0.58));

        // Exponential scene fog
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float edgeFade = 1.0 - smoothstep(0.9, 1.02, vRadial);
        float alpha = clamp((0.76 + fresnel * 0.22) * edgeFade, 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(gridGeo, mat);
  mesh.renderOrder = 2;
  return mesh;
}

/**
 * Volumetric God-Ray / Light Shaft cone shader with edge Fresnel fade,
 * vertical atmospheric falloff, and drifting dust-mote turbulence.
 */
export function createVolumetricShaftMaterial(color = '#ffe6b3'): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uTime: { value: 0 },
      uIntensity: { value: 0.22 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewPos;

      void main() {
        vec3 vDir = normalize(vViewPos);
        float fresnel = pow(abs(dot(normalize(vNormalV), vDir)), 1.65);
        float vertFade = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.12, vUv.y);
        float dust = 0.72 + 0.28 * sin(vUv.y * 18.0 - uTime * 0.55 + vUv.x * 12.0);
        float streaks = 0.6 + 0.4 * sin(vUv.x * 38.0 + uTime * 0.18);
        float alpha = fresnel * vertFade * dust * streaks * uIntensity;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}
