/**
 * Ordered Bayer 8x8 Dither Shader
 * Quantizes the low-res scene render to flat spot inks on void: luma (.r)
 * thresholds against the Bayer matrix, and the plate index (.g, written by
 * the rose shader as band/15) selects which ink a lit dot prints in. Every
 * output pixel is void or exactly ONE flat ink -- the invariant only holds
 * while the scene target stays NearestFilter/8-bit with no MSAA, so blended
 * .g values can never reach the decode.
 * The Bayer matrix lives in an 8x8 DataTexture (Nearest + Repeat) so the
 * threshold lookup works identically on WebGL1 and WebGL2.
 */

import * as THREE from 'three';
import { INK_INDIGO, INK_MADDER, INK_OCHRE, INK_PLUM, INK_SAGE } from '../rose-params';

export const ditherShader = {
  uniforms: {
    tScene: { value: null as THREE.Texture | null },
    tBayer: { value: null as THREE.Texture | null },
    u_lowResolution: { value: new THREE.Vector2(1, 1) },
    u_boneColor: { value: new THREE.Vector3(0.953, 0.941, 0.91) },
    u_voidColor: { value: new THREE.Vector3(0.024, 0.027, 0.031) },
    // Plate inks, band 0 (deepest shadow) through band 5 (highlight).
    // Sage still sits at the very bottom, where green reads as shade rather
    // than foliage and covers the least area.
    // Plum and ochre are DELIBERATELY out of a strict cool-to-warm order.
    // Once bone became the majority plate, whichever ink sits directly below
    // it inherits the whole second-largest region -- the tonal distribution
    // piles up just under the highlight threshold. With ochre there the bloom
    // printed cream-and-gold, warm shadows on a light key, which is the
    // opposite of the intended cool shade. Plum at band 4 is what makes the
    // shading read cool; the warm inks drop to the recesses, where madder
    // reads as light bouncing around inside the bloom.
    u_ink0: { value: new THREE.Vector3(...INK_SAGE) },
    u_ink1: { value: new THREE.Vector3(...INK_INDIGO) },
    u_ink2: { value: new THREE.Vector3(...INK_OCHRE) },
    u_ink3: { value: new THREE.Vector3(...INK_MADDER) },
    u_ink4: { value: new THREE.Vector3(...INK_PLUM) },
    // Stretch: cursor shimmer via displacement buffer (no-op at strength 0)
    tDisplacement: { value: null as THREE.Texture | null },
    u_shimmerStrength: { value: 0.0 },
    // Printed-index clearance: rose luma fades to void inside/near this UV
    // rect (min.xy, max.xy). Defaults offscreen = no fade.
    u_voidRect: { value: new THREE.Vector4(-1, -1, -1, -1) },
    u_voidFeather: { value: 40.0 },
  },

  vertexShader: /* glsl */ `
    varying vec2 vUv;

    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,

  fragmentShader: /* glsl */ `
    uniform sampler2D tScene;
    uniform sampler2D tBayer;
    uniform vec2 u_lowResolution;
    uniform vec3 u_boneColor;
    uniform vec3 u_voidColor;
    uniform vec3 u_ink0;
    uniform vec3 u_ink1;
    uniform vec3 u_ink2;
    uniform vec3 u_ink3;
    uniform vec3 u_ink4;
    uniform sampler2D tDisplacement;
    uniform float u_shimmerStrength;
    uniform vec4 u_voidRect;
    uniform float u_voidFeather;

    varying vec2 vUv;

    void main() {
      vec4 scene = texture2D(tScene, vUv);
      float luma = scene.r;

      // The rose fades to void under the printed index: zero inside the rect,
      // recovering over u_voidFeather texels so the dither dissolves to sparse
      // dots instead of a hard edge (distance in texels keeps it aspect-correct)
      vec2 p = vUv * u_lowResolution;
      vec2 c = clamp(p, u_voidRect.xy * u_lowResolution, u_voidRect.zw * u_lowResolution);
      luma *= smoothstep(0.0, u_voidFeather, length(p - c));

      // Plate select via step/mix chain: GLSL ES 1.0 forbids indexing a
      // uniform array with a texture-derived value, so no palette array here.
      // Band 5 (highlight) falls through to bone.
      float idx = floor(scene.g * 15.0 + 0.5);
      vec3 ink = u_ink0;
      ink = mix(ink, u_ink1, step(0.5, idx));
      ink = mix(ink, u_ink2, step(1.5, idx));
      ink = mix(ink, u_ink3, step(2.5, idx));
      ink = mix(ink, u_ink4, step(3.5, idx));
      ink = mix(ink, u_boneColor, step(4.5, idx));

      // Each low-res texel maps to exactly one Bayer cell (Repeat wrapping tiles it)
      float threshold = texture2D(tBayer, (vUv * u_lowResolution) / 8.0).r;

      // Cursor shimmer: displacement height perturbs the threshold locally
      threshold += (texture2D(tDisplacement, vUv).r - 0.5) * u_shimmerStrength;

      float on = step(threshold, luma);
      gl_FragColor = vec4(mix(u_voidColor, ink, on), 1.0);
    }
  `,
};

/** 8x8 Bayer matrix as a DataTexture, values in (0, 1). */
export function createBayerTexture(): THREE.DataTexture {
  // Standard recursive Bayer 8x8
  const bayer = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30,
    54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23,
    61, 29, 53, 21,
  ];

  const data = new Uint8Array(64 * 4);
  for (let i = 0; i < 64; i++) {
    // +0.5 centers each threshold in its quantization bucket
    const value = Math.round(((bayer[i] + 0.5) / 64) * 255);
    data[i * 4] = value;
    data[i * 4 + 1] = value;
    data[i * 4 + 2] = value;
    data[i * 4 + 3] = 255;
  }

  const texture = new THREE.DataTexture(data, 8, 8, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** Neutral 50%-gray 1x1 texture so the shimmer term is a no-op when unbound. */
export function createNeutralDisplacementTexture(): THREE.DataTexture {
  const data = new Uint8Array([128, 128, 128, 255]);
  const texture = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

