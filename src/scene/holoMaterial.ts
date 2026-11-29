import { AdditiveBlending, Color, DoubleSide, LineBasicMaterial, ShaderMaterial } from "three";

/** Shared clock uniform, advanced once per frame by <HoloClock />. */
export const holoTime = { value: 0 };

const vertexShader = /* glsl */ `
  uniform vec3 uColor;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vColor;
  varying vec3 vWorld;

  void main() {
    vec4 local = vec4(position, 1.0);
    vec3 n = normal;
    #ifdef USE_INSTANCING
      local = instanceMatrix * local;
      n = mat3(instanceMatrix) * n;
    #endif
    vColor = uColor;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #endif
    vec4 world = modelMatrix * local;
    vWorld = world.xyz;
    vec4 view = viewMatrix * world;
    vView = -view.xyz;
    // Hidden instances are scaled to zero, which zeroes the normal: keep it unnormalized here
    // and normalize safely in the fragment shader.
    vNormal = normalMatrix * n;
    gl_Position = projectionMatrix * view;
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uScanDensity;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vColor;
  varying vec3 vWorld;

  void main() {
    // Clamp: rounding can push |dot| past 1, and pow() of a negative base is NaN, which bloom then
    // smears across the whole frame.
    vec3 normalDir = length(vNormal) > 1e-6 ? normalize(vNormal) : vec3(0.0, 1.0, 0.0);
    vec3 viewDir = length(vView) > 1e-6 ? normalize(vView) : vec3(0.0, 0.0, 1.0);
    float facing = clamp(abs(dot(normalDir, viewDir)), 0.0, 1.0);
    float fresnel = pow(1.0 - facing, 2.2);
    // Fine scanlines plus a slow bright band sweeping upward, like a projector refresh.
    float scan = 0.78 + 0.22 * sin(vWorld.y * uScanDensity - uTime * 4.0);
    float sweep = (1.0 - smoothstep(0.0, 0.08, abs(fract(vWorld.y * 0.6 - uTime * 0.25) - 0.5))) * 0.6;
    float flicker = 0.96 + 0.04 * sin(uTime * 23.0 + vWorld.x * 7.0);
    vec3 tint = vColor * (1.0 + fresnel * 0.5);
    vec3 color = tint * (0.4 + 1.15 * fresnel + sweep * 0.6) * scan * flicker;
    float alpha = clamp((0.3 + fresnel * 0.75 + sweep * 0.3) * uOpacity, 0.0, 1.0);
    // Never emit NaN: bloom would smear a single bad pixel over the whole frame.
    if (any(isnan(color)) || isnan(alpha)) discard;
    gl_FragColor = vec4(max(color, 0.0), alpha);
  }
`;

interface HoloOptions {
  color?: string;
  opacity?: number;
  scanDensity?: number;
}

/** Fresnel-rim, scanline hologram material. Works on plain and instanced meshes (instance colors included). */
export function createHoloMaterial({ color = "#4de8ff", opacity = 1, scanDensity = 90 }: HoloOptions = {}): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      uTime: holoTime,
      uColor: { value: new Color(color) },
      uOpacity: { value: opacity },
      uScanDensity: { value: scanDensity },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}

/** Crisp glowing wireframe drawn over hologram surfaces. */
export function createEdgeMaterial(color: string, opacity = 0.9): LineBasicMaterial {
  return new LineBasicMaterial({ color, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false });
}
