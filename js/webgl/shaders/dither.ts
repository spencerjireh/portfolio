/**
 * Composite pass: the plate, the diagram, and the paper between them.
 *
 * One full-resolution quad paints the whole canvas. Inside the PLATE figure it
 * is the threshold-screen dither it always was: the low-res scene render's
 * luma (.r) becomes a COVERAGE and thresholds against a tiled screen texture,
 * the plate index (.g, written by the rose shader as plate/15) selects which
 * ink that cell prints in, and every cell is sky or exactly ONE flat ink. That
 * invariant only holds while the plate target stays NearestFilter/8-bit with no
 * MSAA, so blended .g values can never reach the decode.
 *
 * Luma is coverage, NOT brightness, and that is the whole subtlety of this
 * pass. A cell prints ink or it shows sky, so a run of cells only reads as
 * SHADING if the ink sits on one side of the sky in value. Bone ink IS the
 * paper colour and sits above the sky: the rose is the paper showing through
 * the blue, as the clouds are in the atlas plates this page is drawn from, and
 * more coverage means lighter. The four accent inks sit BELOW the sky, so for
 * them the relation inverts and coverage is flipped per plate (u_inkPolarity):
 * they are engravings, where the sky is the highlight and the ink is the
 * shadow. Four of the five plates had no such flip until 2026-09-04 and shaded
 * backwards, which is what made the print read as mud.
 *
 * The sky under the print is the one continuous term: a base gradient with
 * soft cloud tone from a baked noise texture (sky-texture.ts), drifting slowly.
 * It is never put through the screen for tone -- but it LEAVES through the
 * screen: u_printDensity erodes the sky cell by cell along with the rose, so
 * when a record lifts the plate the whole figure goes to paper the way the
 * type does.
 *
 * Inside the DIAGRAM figure the second render (shaders/diagram.ts) is read as
 * an engraver would: a pixel is inked where the petal changes and this side is
 * nearer, where the depth folds, or where the midrib hairline runs. One pixel
 * per texel, so the lines are hairlines. Gated by the same density on the same
 * 2px lattice.
 *
 * Rects arrive in CANVAS PIXELS (left, top in GL y-up, width, height), rounded,
 * so a plate cell is exactly one 2x2 block anchored at the figure's top-left.
 * Viewport fractions times a resolution reintroduced float error at the cell
 * boundary, and window.innerWidth disagrees with the canvas by a scrollbar.
 *
 * The screen is a DataTexture (Nearest + Repeat) built from the registry in
 * screens.generated.ts, which scripts/make-screen.mjs writes. The plate ships
 * through a 64x64 blue-noise stipple; u_screenSize is the tile's side.
 */

import * as THREE from 'three';
import {
  DIAGRAM,
  INK_CRIMSON,
  INK_LINE,
  INK_MADDER,
  INK_POLARITY,
  INK_ROSE,
  INK_SAGE,
  PAPER,
  SKY,
} from '../rose-params';
import { SCREENS, type ScreenName } from './screens.generated';

export const ditherShader = {
  uniforms: {
    tPlate: { value: null as THREE.Texture | null },
    tDiagram: { value: null as THREE.Texture | null },
    tSky: { value: null as THREE.Texture | null },
    tScreen: { value: null as THREE.Texture | null },
    /** Cells per side of the screen tile; set alongside tScreen by ThreeManager. */
    u_screenSize: { value: 8.0 },
    /** Figure rects in canvas px: (left, top as GL y, width, height). Zero size = absent. */
    u_plateRect: { value: new THREE.Vector4(0, 0, 0, 0) },
    u_diagramRect: { value: new THREE.Vector4(0, 0, 0, 0) },
    /** The plate target's size in texels (one texel per 2x2 canvas px). */
    u_plateSize: { value: new THREE.Vector2(1, 1) },
    /** Paper, which is also the bone ink: mirrors --bone in css/design-tokens.css. */
    u_paperColor: { value: new THREE.Vector3(...PAPER) },
    u_boneColor: { value: new THREE.Vector3(...PAPER) },
    /** The diagram's line ink: mirrors --ink. */
    u_inkLine: { value: new THREE.Vector3(...INK_LINE) },
    // Plate inks, in the canonical order documented in rose-params.ts:
    // 0 = rose, 1 = madder, 2 = sage, 3 = crimson, 4 = bone (u_boneColor).
    // The index is the PETAL's plate, not a tonal band -- except crimson, which
    // the rose shader's wedge paints from geometry within a petal.
    u_ink0: { value: new THREE.Vector3(...INK_ROSE) },
    u_ink1: { value: new THREE.Vector3(...INK_MADDER) },
    u_ink2: { value: new THREE.Vector3(...INK_SAGE) },
    u_ink3: { value: new THREE.Vector3(...INK_CRIMSON) },

    // Coverage polarity for plates 0..3; bone (plate 4) is always 0. See
    // INK_POLARITY in rose-params.ts for the rule that sets these.
    u_inkPolarity: { value: new THREE.Vector4(...INK_POLARITY) },
    // The sky. Deep at the head of the plate, paler toward its foot, with
    // cloud tone lifting toward paper. Dials in SKY (rose-params.ts).
    u_sky: { value: new THREE.Vector3(...SKY.LOWER) },
    u_skyDeep: { value: new THREE.Vector3(...SKY.UPPER) },
    u_skyCloud: { value: SKY.CLOUD },
    u_skyDrift: { value: new THREE.Vector2(...SKY.DRIFT) },
    u_skyStretch: { value: SKY.STRETCH },
    u_skyTime: { value: 0.0 },
    /**
     * How much ink the plate is carrying, in [0, 1]. Multiplies coverage after
     * the polarity flip and before the screen threshold -- the order matters,
     * see the plate branch -- so the print thins into sparser and sparser dots and
     * then stops -- the plate being taken off the page when a record is set in
     * its place (js/webgl/plate-restrike.ts). The sky and the diagram erode
     * through the same screen on the same value, so the figure leaves whole.
     *
     * This is a screen, not a fade: at 0.4 the bloom is still fully drawn, it is
     * simply carrying less ink, so the dither structure survives all the way
     * down instead of dissolving into a gray.
     */
    u_printDensity: { value: 1.0 },
    /** Second-difference depth threshold for a fold line inside one petal. */
    u_foldThreshold: { value: DIAGRAM.FOLD_THRESHOLD },
  },

  vertexShader: /* glsl */ `
    void main() {
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,

  fragmentShader: /* glsl */ `
    uniform sampler2D tPlate;
    uniform sampler2D tDiagram;
    uniform sampler2D tSky;
    uniform sampler2D tScreen;
    uniform float u_screenSize;
    uniform vec4 u_plateRect;
    uniform vec4 u_diagramRect;
    uniform vec2 u_plateSize;
    uniform vec3 u_paperColor;
    uniform vec3 u_boneColor;
    uniform vec3 u_inkLine;
    uniform vec3 u_ink0;
    uniform vec3 u_ink1;
    uniform vec3 u_ink2;
    uniform vec3 u_ink3;
    uniform vec4 u_inkPolarity;
    uniform vec3 u_sky;
    uniform vec3 u_skyDeep;
    uniform float u_skyCloud;
    uniform vec2 u_skyDrift;
    uniform float u_skyStretch;
    uniform float u_skyTime;
    uniform float u_printDensity;
    uniform float u_foldThreshold;

    // Pixel offset from a rect's top-left corner, y down. Negative or past
    // the size means outside.
    vec2 local(vec4 rect, vec2 frag) {
      return vec2(frag.x - rect.x, rect.y - frag.y);
    }

    bool inside(vec2 lp, vec4 rect) {
      return all(greaterThanEqual(lp, vec2(0.0))) && all(lessThan(lp, rect.zw));
    }

    // The screen's threshold for a 2px cell. Integer modulo, so a cell maps to
    // exactly one screen texel however the rect is placed.
    float screenAt(ivec2 cell) {
      int s = int(u_screenSize);
      return texelFetch(tScreen, ivec2(cell.x % s, cell.y % s), 0).r;
    }

    vec3 skyAt(vec2 uv, vec4 rect) {
      // Aspect-correct, so the cloud is not stretched by the figure's shape;
      // the horizontal stretch is the only distortion, and it is on purpose.
      vec2 st = vec2(uv.x * (rect.z / rect.w) * u_skyStretch, uv.y);
      vec2 drift = u_skyTime * u_skyDrift;
      vec4 n4 = textureLod(tSky, st + drift, 0.0);
      vec4 n4b = textureLod(tSky, st * 1.7 + drift * 1.4 + vec2(0.31, 0.57), 0.0);
      float n = 0.45 * n4.r + 0.3 * n4.g + 0.17 * n4b.b + 0.08 * n4b.a;
      vec3 base = mix(u_skyDeep, u_sky, uv.y);
      // The cloud never reaches paper: the rose's bone is the brightest thing
      // on the plate, so the print stays legible where it crosses a cloud.
      float cloud = u_skyCloud * smoothstep(0.52, 0.85, n);
      return mix(base, u_paperColor, cloud);
    }

    float depthOf(vec4 g) {
      // Background (petal 0) sits at the far limit so a silhouette edge is
      // always on the bloom's side.
      return g.r > 0.0 ? g.g + g.b / 255.0 : 1.0;
    }

    int petalOf(vec4 g) {
      return int(floor(g.r * 255.0 + 0.5));
    }

    void main() {
      vec2 f = gl_FragCoord.xy;
      vec3 col = u_paperColor;

      vec2 lp = local(u_plateRect, f);
      vec2 ld = local(u_diagramRect, f);

      if (inside(lp, u_plateRect)) {
        // One low-res texel per 2x2 canvas px, anchored at the figure's top-left.
        ivec2 cell = ivec2(floor(lp / 2.0));
        ivec2 size = ivec2(u_plateSize);
        ivec2 t = ivec2(cell.x, size.y - 1 - cell.y);
        t = clamp(t, ivec2(0), size - 1);
        vec4 scene = texelFetch(tPlate, t, 0);
        float threshold = screenAt(cell);

        // Plate select via a step/mix chain: branchless. Bone is last so any
        // out-of-range index degrades to the majority plate rather than to an
        // accent ink. Order is canonical; see rose-params.ts.
        float idx = floor(scene.g * 15.0 + 0.5);
        vec3 ink = u_ink0;
        ink = mix(ink, u_ink1, step(0.5, idx));
        ink = mix(ink, u_ink2, step(1.5, idx));
        ink = mix(ink, u_ink3, step(2.5, idx));
        ink = mix(ink, u_boneColor, step(3.5, idx));

        // Polarity, decoded off the same chain. A light ink (bone) prints where
        // the surface is lit; a dark ink prints where it is SHADED, because on
        // a sky ground a dark ink is the shadow and the sky is the highlight.
        // Without this the four accent plates shade backwards -- the whole
        // reason the print read as mud. See INK_POLARITY in rose-params.ts.
        float pol = u_inkPolarity.x;
        pol = mix(pol, u_inkPolarity.y, step(0.5, idx));
        pol = mix(pol, u_inkPolarity.z, step(1.5, idx));
        pol = mix(pol, u_inkPolarity.w, step(2.5, idx));
        pol = mix(pol, 0.0, step(3.5, idx));

        // Three things in one line, and the order of all three is load-bearing:
        //
        //   scene.a  gates on coverage. Off the bloom both .r and .g are 0, so
        //            idx decodes to plate 0; an inverted plate 0 would give
        //            1 - 0 = 1 and flood the whole plate with solid ink.
        //   1 - .r   is the polarity flip, before the density.
        //   density  multiplies LAST. Applied to scene.r instead, lowering it
        //            would give an inverted plate MORE ink and the record-open
        //            erode would run backwards on half the bloom.
        //
        // Both polarities now erode to zero coverage together, which is what
        // plate-restrike.ts means by taking the plate off.
        float cov = mix(scene.r, 1.0 - scene.r, pol) * scene.a * u_printDensity;

        float on = step(threshold, cov);
        // The sky itself leaves through the screen with the plate.
        float skyOn = step(threshold, u_printDensity);

        vec3 sky = skyAt(lp / u_plateRect.zw, u_plateRect);
        // Sub-level jitter against 8-bit banding on the sky's ramps: the
        // screen sampled per canvas pixel at 1/255 amplitude. Below one level
        // it is not a screen, it is rounding.
        sky += (texture2D(tScreen, f / u_screenSize).r - 0.5) / 255.0;

        col = mix(u_paperColor, mix(sky, ink, on), skyOn);
      } else if (inside(ld, u_diagramRect)) {
        ivec2 size = ivec2(u_diagramRect.zw);
        ivec2 t = ivec2(int(ld.x), size.y - 1 - int(ld.y));
        vec4 c = texelFetch(tDiagram, t, 0);
        vec4 l = texelFetch(tDiagram, clamp(t + ivec2(-1, 0), ivec2(0), size - 1), 0);
        vec4 r = texelFetch(tDiagram, clamp(t + ivec2(1, 0), ivec2(0), size - 1), 0);
        vec4 u = texelFetch(tDiagram, clamp(t + ivec2(0, 1), ivec2(0), size - 1), 0);
        vec4 d = texelFetch(tDiagram, clamp(t + ivec2(0, -1), ivec2(0), size - 1), 0);

        int id = petalOf(c);
        float dc = depthOf(c);
        float dl = depthOf(l);
        float dr = depthOf(r);
        float du = depthOf(u);
        float dd = depthOf(d);

        // Contour: the petal changes and THIS side is the nearer one, so each
        // boundary is drawn once, on the occluding petal, one pixel wide.
        bool edge = (petalOf(l) != id && dc <= dl)
                 || (petalOf(r) != id && dc <= dr)
                 || (petalOf(u) != id && dc <= du)
                 || (petalOf(d) != id && dc <= dd);
        // Fold: a crease within one petal shows as a kink in depth. Second
        // difference, not first -- a first difference fires on every grazing
        // surface. Only where all three samples are the same petal.
        bool fold = id > 0 && (
             (petalOf(l) == id && petalOf(r) == id && abs(dl + dr - 2.0 * dc) > u_foldThreshold)
          || (petalOf(u) == id && petalOf(d) == id && abs(du + dd - 2.0 * dc) > u_foldThreshold));
        bool hair = id > 0 && c.a > 0.5;

        float ink = (edge || fold || hair) ? 1.0 : 0.0;
        // The drawing leaves with the plate, through the same lattice.
        ink *= step(screenAt(ivec2(floor(ld / 2.0))), u_printDensity);

        col = mix(u_paperColor, u_inkLine, ink);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/**
 * A screen from the registry as a DataTexture, values in (0, 1). Nearest and
 * Repeat are load-bearing: the composite fetches one texel per cell, and the
 * jitter line tiles it by wrapping.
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
