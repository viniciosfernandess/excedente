import { AdditiveBlending, Color, DoubleSide, ShaderMaterial } from "three";
import { holoTime } from "./holoMaterial";

const vertexShader = /* glsl */ `
  uniform vec3 uColor;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vPhase;

  void main() {
    vUv = uv;
    vColor = uColor;
    vec4 local = vec4(position, 1.0);
    vPhase = 0.0;
    #ifdef USE_INSTANCING
      local = instanceMatrix * local;
      // Different pulse phase per marker, derived from its position on the map.
      vPhase = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
    #endif
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #endif
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * local;
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vPhase;

  void main() {
    float r = length(vUv - 0.5) * 2.0;
    if (r > 1.0) discard;
    float rim = smoothstep(0.86, 0.95, r) * (1.0 - smoothstep(0.95, 1.0, r));
    float fill = 0.1 * (1.0 - r * 0.6);
    float wave = fract(uTime * 0.35 + vPhase);
    float ripple = (1.0 - smoothstep(0.0, 0.05, abs(r - wave))) * (1.0 - wave);
    float core = (1.0 - smoothstep(0.0, 0.12, r)) * 0.45;
    float alpha = (rim * 0.9 + fill + ripple * 0.7 + core) * uOpacity;
    vec3 color = vColor * (0.8 + rim + core);
    if (any(isnan(color)) || isnan(alpha)) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

/** Flat glowing disc with a rim, a bright core and a ripple that travels outward. Instance colors supported. */
export function createPulseMaterial(color = "#4de8ff", opacity = 1): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uTime: holoTime, uColor: { value: new Color(color) }, uOpacity: { value: opacity } },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}
