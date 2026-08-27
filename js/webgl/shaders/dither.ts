/**
 * Ordered Bayer 8x8 Dither Shader
 * Quantizes the low-res scene render to flat spot inks on void: luma (.r)
 * thresholds against the Bayer matrix, and the plate index (.g, written by
 * the rose shader as plate/15) selects which ink a lit dot prints in. Every
 * output pixel is void or exactly ONE flat ink -- the invariant only holds
 * while the scene target stays NearestFilter/8-bit with no MSAA, so blended
 * .g values can never reach the decode.
 * The Bayer matrix lives in an 8x8 DataTexture (Nearest + Repeat) so the
 * threshold lookup works identically on WebGL1 and WebGL2.
 */

import * as THREE from 'three';
import { INK_CRIMSON, INK_MADDER, INK_ROSE, INK_SAGE, TABLE } from '../rose-params';

export const ditherShader = {
  uniforms: {
    tScene: { value: null as THREE.Texture | null },
    tBayer: { value: null as THREE.Texture | null },
    u_lowResolution: { value: new THREE.Vector2(1, 1) },
    u_boneColor: { value: new THREE.Vector3(0.953, 0.941, 0.91) },
    u_voidColor: { value: new THREE.Vector3(0.024, 0.027, 0.031) },
    // Plate inks, in the canonical order documented in rose-params.ts:
    // 0 = rose, 1 = madder, 2 = sage, 3 = crimson, 4 = bone (u_boneColor).
    // The index is the PETAL's plate, not a tonal band -- except crimson, which
    // the rose shader's wedge paints from geometry within a petal.
    u_ink0: { value: new THREE.Vector3(...INK_ROSE) },
    u_ink1: { value: new THREE.Vector3(...INK_MADDER) },
    u_ink2: { value: new THREE.Vector3(...INK_SAGE) },
    u_ink3: { value: new THREE.Vector3(...INK_CRIMSON) },
    // Printed-index clearance: rose luma fades to void inside/near this UV
    // rect (min.xy, max.xy). Defaults offscreen = no fade.
    u_voidRect: { value: new THREE.Vector4(-1, -1, -1, -1) },
    /**
     * How much ink the plate is carrying, in [0, 1]. Multiplies luma before the
     * Bayer threshold, so the print thins out into sparser and sparser dots and
     * then stops — the plate being taken off the table when a record is set in
     * its place (js/webgl/plate-restrike.ts).
     *
     * This is a screen, not a fade: at 0.4 the bloom is still fully drawn, it is
     * simply carrying less ink, so the dither structure survives all the way
     * down instead of dissolving into a gray. Which is the point — an opacity
     * ramp on the canvas would cross-fade the two-tone print through tones that
     * are not in the palette.
     */
    u_printDensity: { value: 1.0 },
    // Texels, not pixels. Tightened from 40 (~80 CSS px) once the fit solve grew
    // the bloom into the printed index's corner: at the old width the fade ate a
    // visible bite out of the silhouette and read as damage, where a short one
    // reads as a reserve left in the plate for the type.
    u_voidFeather: { value: 24.0 },
    /**
     * The table's light and the hand's field. Both are LUMA, folded in before
     * the threshold, so they are screened by the same Bayer matrix as the
     * bloom and leave with the plate under u_printDensity. Neither moves
     * anything: the only thing the pointer changes on the table is how many
     * cells clear the threshold. Dials live in TABLE (rose-params.ts).
     *
     * Light: a radial falloff from one corner of the viewport, in viewport
     * heights, giving the void a sparse resting tone so the bloom sits on
     * something. Hand: a smaller radial bias that follows the eased pointer,
     * added to the bloom's own luma (it fills in a little) and nowhere else:
     * the bare table is untouched by the hand. Void cells lit by the light
     * are forced to bone, or the plate-select chain would print them rose.
     */
    u_lightOrigin: { value: new THREE.Vector2(TABLE.LIGHT_ORIGIN[0], TABLE.LIGHT_ORIGIN[1]) },
    u_lightReach: { value: TABLE.LIGHT_REACH },
    u_lightLuma: { value: TABLE.LIGHT_LUMA },
    u_handCenter: { value: new THREE.Vector2(0.5, 0.5) },
    u_handStrength: { value: 0.0 },
    u_handRadius: { value: TABLE.HAND_RADIUS },
    u_handBias: { value: TABLE.HAND_BIAS },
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
    uniform vec4 u_voidRect;
    uniform float u_voidFeather;
    uniform float u_printDensity;
    uniform vec2 u_lightOrigin;
    uniform float u_lightReach;
    uniform float u_lightLuma;
    uniform vec2 u_handCenter;
    uniform float u_handStrength;
    uniform float u_handRadius;
    uniform float u_handBias;

    varying vec2 vUv;

    void main() {
      vec4 scene = texture2D(tScene, vUv);
      // Distances in texels so the fields are circles, not ellipses.
      vec2 p = vUv * u_lowResolution;
      float vh = u_lowResolution.y;

      // The hand's field and the table's light (see the uniform notes).
      float hand = u_handStrength * u_handBias
        * (1.0 - smoothstep(0.0, u_handRadius * vh, distance(p, u_handCenter * u_lowResolution)));
      float light = u_lightLuma
        * (1.0 - smoothstep(0.0, u_lightReach * vh, distance(p, u_lightOrigin * u_lowResolution)));

      // The bloom fills in a little under the hand -- and ONLY the bloom: the
      // hand bends the screen where there is print under it, and the bare
      // table carries nothing but its static light. Ink last, so everything
      // screens against what the plate is actually carrying: at 0 nothing
      // clears the Bayer threshold and the table is bare, light and all.
      float printed = step(0.002, scene.r);
      float luma = max(scene.r + hand * printed, light) * u_printDensity;

      // The print fades to void under the printed index: zero inside the rect,
      // recovering over u_voidFeather texels so the dither dissolves to sparse
      // dots instead of a hard edge (distance in texels keeps it aspect-correct)
      vec2 c = clamp(p, u_voidRect.xy * u_lowResolution, u_voidRect.zw * u_lowResolution);
      luma *= smoothstep(0.0, u_voidFeather, length(p - c));

      // Plate select via a step/mix chain: branchless, and cheaper than the
      // equivalent conditional. Bone is last so any out-of-range index degrades
      // to the majority plate rather than to an accent ink -- which is why
      // crimson was inserted at 3 and bone moved to 4, rather than the reverse.
      // Order is canonical; see rose-params.ts.
      float idx = floor(scene.g * 15.0 + 0.5);
      vec3 ink = u_ink0;
      ink = mix(ink, u_ink1, step(0.5, idx));
      ink = mix(ink, u_ink2, step(1.5, idx));
      ink = mix(ink, u_ink3, step(2.5, idx));
      ink = mix(ink, u_boneColor, step(3.5, idx));
      // A bare-table cell lit by the field prints in bone, never in a plate ink
      ink = mix(ink, u_boneColor, step(scene.r, 0.0));

      // Each low-res texel maps to exactly one Bayer cell (Repeat wrapping tiles it)
      float threshold = texture2D(tBayer, (vUv * u_lowResolution) / 8.0).r;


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
