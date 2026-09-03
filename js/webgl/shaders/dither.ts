/**
 * Threshold-screen dither shader
 * Quantizes the low-res scene render to flat spot inks on void: luma (.r)
 * thresholds against a tiled screen texture, and the plate index (.g, written
 * by the rose shader as plate/15) selects which ink a lit dot prints in. Every
 * output pixel is void or exactly ONE flat ink -- the invariant only holds
 * while the scene target stays NearestFilter/8-bit with no MSAA, so blended
 * .g values can never reach the decode.
 *
 * The screen is a DataTexture (Nearest + Repeat) built from the registry in
 * screens.generated.ts, which scripts/make-screen.mjs writes. The plate ships
 * through a 64x64 blue-noise stipple (the tone reads as mezzotint grain rather
 * than a grid); the Bayer 8x8 it was printed through before stays registered
 * as the baseline. u_screenSize is the tile's side so the tiling divides by
 * the right number whatever screen is loaded.
 */

import * as THREE from 'three';
import { INK_CRIMSON, INK_MADDER, INK_ROSE, INK_SAGE } from '../rose-params';
import { SCREENS, type ScreenName } from './screens.generated';

export const ditherShader = {
  uniforms: {
    tScene: { value: null as THREE.Texture | null },
    tScreen: { value: null as THREE.Texture | null },
    /** Cells per side of the screen tile; set alongside tScreen by ThreeManager. */
    u_screenSize: { value: 8.0 },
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
     * screen threshold, so the print thins out into sparser and sparser dots and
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
    uniform sampler2D tScreen;
    uniform float u_screenSize;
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

    varying vec2 vUv;

    void main() {
      vec4 scene = texture2D(tScene, vUv);
      // Ink first, so everything below screens against what the plate is
      // actually carrying. At 0 nothing clears the screen's threshold and the
      // table is bare.
      float luma = scene.r * u_printDensity;

      // The rose fades to void under the printed index: zero inside the rect,
      // recovering over u_voidFeather texels so the dither dissolves to sparse
      // dots instead of a hard edge (distance in texels keeps it aspect-correct)
      vec2 p = vUv * u_lowResolution;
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

      // Each low-res texel maps to exactly one screen cell (Repeat wrapping tiles it)
      float threshold = texture2D(tScreen, (vUv * u_lowResolution) / u_screenSize).r;

      float on = step(threshold, luma);
      gl_FragColor = vec4(mix(u_voidColor, ink, on), 1.0);
    }
  `,
};

/**
 * A screen from the registry as a DataTexture, values in (0, 1). Nearest and
 * Repeat are load-bearing: the shader relies on one texel per cell and on the
 * tile wrapping, and on WebGL1 Repeat needs a power-of-two side, which every
 * registered screen has.
 */
export function createScreenTexture(name: ScreenName): { texture: THREE.DataTexture; size: number } {
  const { size, data } = SCREENS[name];
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = data[i];
    rgba[i * 4 + 1] = data[i];
    rgba[i * 4 + 2] = data[i];
    rgba[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return { texture, size };
}
