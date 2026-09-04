/**
 * Rose print shader.
 *
 * Draws the sculpted bloom (assets/rose.glb, see docs/rose-spec.md) as a
 * chromolithograph separation. This shader does NOT output colour -- it writes a
 * G-buffer that the dither pass resolves into flat spot inks:
 *
 *   .r  tone, thresholded against the dither pass's screen
 *   .g  plate index as index/15
 *   .b  debug channel, selected by u_debugChannel (0 in production)
 *   .a  coverage, 1 wherever the bloom is
 *
 * The encoding only survives because the scene target is NearestFilter, 8-bit,
 * no MSAA. Any filtering or blending corrupts the plate decode and prints an ink
 * that was never in the palette.
 *
 * Geometry comes from the bake, which supplies everything the old parametric
 * surface used to derive from its own domain. Petals are separate connected
 * components, so per-petal data is exactly constant across a petal and the ink
 * boundary is geometric rather than a threshold on a continuous field.
 */

import * as THREE from 'three';
import { PLATE_CRIMSON } from '../rose-params';

/**
 * Debug channels written to .b. Must match rose-probe's menu.
 *
 * PRE_WINDOW is the one to solve the tone window against: it is the value
 * u_toneBlack/u_toneWhite actually compare, i.e. after depth lift, furl shade,
 * per-petal jitter and crease. RAW_LUMA is lighting only and sits earlier in
 * the chain -- useful for judging the light rig, wrong for setting the window.
 */
export const DEBUG_CHANNEL = {
  OFF: 0,
  PRE_WINDOW: 1,
  WINDOWED: 2,
  RIM: 3,
  BOUNDARY: 4,
  NDL: 5,
  PETAL: 6,
  AXIS_R: 7,
  RAW_LUMA: 8,
  AO: 9,
  MIDRIB: 10,
  WEDGE: 11,
} as const;

export const roseShader = {
  uniforms: {
    // Aimed for the face-forward pose: upper left, well in front of the plane,
    // so the petal faces catch light and the recesses fall away
    u_lightDir: { value: new THREE.Vector3(-0.35, 0.5, 0.79).normalize() },
    u_ambient: { value: 0.3 },
    // Diffuse up and fill down relative to the parametric era: a sculpt has real
    // occlusion, so the wrap term was flattening petals the geometry had already
    // separated.
    u_diffuse: { value: 0.62 },
    u_fill: { value: 0.3 },
    u_rimStrength: { value: 0.12 },

    // Depth tone: view-space z of the bloom center, and luma gained per world
    // unit in front of it. Lambert alone gives near-identical values to stacked
    // petals at the same angle, so without this the layering flattens.
    // Nearly tripled for the mesh -- with ~35 overlapping petals this is the
    // term doing the most work to make the bloom read as layers rather than one
    // murky field, and at 0.3 it was far too weak to separate them.
    //
    // OVERWRITTEN AT CONSTRUCTION from -camera.position.z (three-manager). This
    // default only applies if the material is used outside that path; it is not
    // the shipped value, and editing it here changes nothing.
    u_depthRef: { value: -6.0 },
    u_depthLift: { value: 0.85 },

    // Engraved crease, keyed to distance from the petal's own boundary. On the
    // old fused surface this could only find the seam between scallops; with
    // separate islands it draws every petal's contour.
    u_creaseWidth: { value: 0.4 },
    u_creaseDepth: { value: 0.78 },

    // Sparsest printable band. Luma is COVERAGE in the composite, so a zero
    // band is not a shadow, it is a hole where the sky shows through -- which
    // cuts the silhouette into islands rather than shading it. (The comment
    // here used to say "bone-on-void"; the ground inside the plate has been sky
    // since 2026-09-03, but the conclusion is unchanged.)
    //
    // 0.30 kept every shaded surface at mid stipple and the print read flat;
    // 0.20 let recesses drop to a sparse field (verified across three poses
    // 2026-08-04); 0.13 opens the bottom of the range further so the shadows
    // are genuinely sparse rather than mid-grain. Do not go much below this:
    // the outline and rim terms multiply luma AFTER the floor, so a shadowed
    // silhouette edge already lands near zero, and thinning the field beside it
    // is what brings the islands back.
    u_shadowFloor: { value: 0.13 },
    // Densest printable band. This was 0.88 on the argument that 1.0 would make
    // the majority plate "print as flat unbroken ink and lose its halftone".
    // That argument is struck (2026-09-04): with both ends closed the whole
    // bloom lived in the one coverage band where a screen makes mid-grain and
    // nothing else, which is exactly the mud, and a cell that is never solid is
    // also free to blink as the bloom turns. Flat ink in the lit petals is what
    // a plate looks like; the halftone belongs in the transition band.
    //
    // Held just under 1.0 rather than at it, and for a different reason than
    // before: bone IS u_paperColor, so a fully solid bone petal touching the
    // figure border reads as a bite out of the plate rather than as a lit
    // surface. 0.97 keeps a thread of sky in the brightest cells.
    u_highlightDensity: { value: 0.97 },

    // Tone window: normalize luma into [black, white], then gamma. Its only job
    // is shaping the dot-density curve within a petal, so it is wide and
    // near-linear.
    //
    // Measured against the SCAFFOLD bloom (scripts/scaffold/make_rose_blend.py)
    // with occlusion at 0.5. These are provisional by construction: rose.blend is
    // about to be hand-sculpted, and that invalidates them completely. Do not
    // invest in refining them against this mesh.
    // RE-SOLVE AFTER ANY CHANGE TO THE MESH OR THE SHADING TERMS ABOVE:
    //   __rose.debug(1); __rose.measure()
    // and take the reported P2/P98. This window is worth almost nothing carried
    // across a geometry change, and getting it wrong is invisible in review.
    //
    // Both failure directions have now been seen for real. Fitted to the old
    // parametric surface (0.08/0.40) the window sat BELOW a mesh's distribution
    // and 40% of the print saturated to flat unbroken ink. Fitted to the
    // placeholder (0.51/1.00) it sat ABOVE this bloom's and 85% crushed to the
    // shadow floor -- a dark blob. Both looked like "the geometry is wrong".
    // Averaged over three poses around the precession cycle: the silhouette
    // changes enough across 44s to move P2/P98 by ~0.03, so a single reading
    // fits the window to whichever frame you happened to catch.
    // Re-solved 2026-08-04 against the 43-island mesh (denser bloom, deeper
    // occlusion, base shade): clip fractions balanced with a bias toward
    // keeping form in the lit petals.
    u_toneBlack: { value: 0.02 },
    // Re-solved 2026-09-04 against the shipped mesh, 0.64 -> 0.40. Measured on
    // the plate at the old value: 1.5% of the bloom printed solid and the bone
    // plate's median cell sat at 0.48 coverage -- a 50% stipple over the whole
    // flower, which is what the print read as. At 0.40 that is 20% solid and a
    // 0.67 median: the body of the petals goes flat and the halftone falls back
    // to the transition band where it belongs. Below about 0.34 the gain stops
    // and the gradation starts going with it.
    u_toneWhite: { value: 0.4 },
    u_toneGamma: { value: 0.9 },

    // Engraved outline: near-silhouette darkening, applied last so it draws thin
    // lines over finished tone. The one term allowed to punch through the floor.
    u_outlineStart: { value: 0.62 },
    u_outlineDepth: { value: 0.9 },
    // Inked petal rim, independent of view angle: the outline term only finds
    // silhouettes, so a petal edge facing the camera has nothing separating it
    // from the petal behind.
    u_rimInkStart: { value: 0.9 },
    u_rimInk: { value: 0.85 },

    // Baked occlusion, from _ROSE.w. Distance-weighted cavity occlusion measured
    // against the real geometry, so it knows what is buried behind what -- which
    // is the one thing no amount of per-fragment shading can work out. It is what
    // supplies the throat shadow and the separation between overlapping whorls.
    //
    // Gamma > 1 on purpose: the measured field is top-heavy (p50 ~0.38, p98
    // ~0.80), and squaring it concentrates the darkening into genuinely buried
    // geometry instead of dimming the whole bloom uniformly.
    // Measured, and worth knowing before you retune: with the tone window
    // re-solved to the measured P2/P98 at each setting, the windowed histogram
    // barely moves across the whole range (10th-90th spread 0.510 at strength 0
    // against 0.557 at 0.65). The window normalizes away almost everything a
    // percentile can see. AO's value is not in the DISTRIBUTION, it is in WHERE
    // the darkness lands -- the throat and the overlaps rather than wherever
    // lambert happened to put it. So the numbers set the window and the eye has
    // to pick this. Judge it from dithered screenshots only.
    u_aoStrength: { value: 0.5 },
    u_aoGamma: { value: 1.6 },

    // Shade rooted at the petal's attachment, fading out along the rim field.
    // A broad guard petal facing the camera has a slowly-turning normal and
    // near-zero occlusion, so NOTHING else modulates it and it prints as a
    // blank bone blob -- tone cannot describe a flat surface. This gradient is
    // geometry the lighting cannot see: every real petal darkens into its own
    // throat. Runs pre-window like AO, so the P2/P98 re-solve accounts for it.
    u_baseShade: { value: 0.3 },
    u_baseShadeSpan: { value: 0.55 },

    // Furl occlusion: the hand-rolled ancestor of u_aoStrength, keyed on radius
    // alone. Held at 1.0 (off) since the bake started supplying real occlusion --
    // the two describe the same shadow, and stacked they printed the eye as a
    // black hole. Kept, not deleted: if a future sculpt opens its centre enough
    // that the eye stops reading as deep, this is the dial that fakes it back.
    u_furlShade: { value: 1.0 },
    u_furlR0: { value: 0.05 },
    u_furlR1: { value: 0.25 },

    // Per-petal tone jitter, in luma. Geometry alone cannot separate the outer
    // whorl -- those petals lie nearly flat and shade almost identically. Giving
    // each its own tone is what an engraver does anyway: the plate separates
    // forms by assigning them tones, not by simulating light.
    u_petalToneAmp: { value: 0.05 },

    // Per-petal plate table, 256x1 RGBA8. R = plate index, G = wedge strength,
    // B = per-petal turn offset. A texture rather than a uniform array because
    // the index comes from a vertex attribute.
    u_plateLUT: { value: null as THREE.Texture | null },

    // The V-wedge: crimson at the petal's base along its midrib, fading to the
    // petal's own plate at the flanks and tip. A bicolour rose, drawn the way a
    // chromolithograph draws one -- not by mixing ink but by interleaving two
    // stones' dots, which is what thresholding the plate choice against an
    // ordered screen does.
    //
    // Keyed to GEOMETRY (midrib x rim), never to luma. Keying colour to tone was
    // tried in this file's history and printed like an oil slick, because the
    // plate boundaries became contour lines of the lighting running across
    // forms. A wedge cannot do that: the fields it reads are baked into the
    // mesh, so it cannot flicker in the breeze or swing with the spin.
    //
    // How far up the petal the wedge reaches. rim0 is deliberately NOT 0: in a
    // hybrid tea most petals' true attachment is buried behind the petal in
    // front, so a wedge rooted at rim 0 would be invisible over most of the
    // bloom. Root it where the petal visually emerges.
    u_wedgeRim0: { value: 0.22 },
    // Wedge coverage is re-solved against the MESH DENSITY, not fixed: on the
    // 32-island bloom 0.80/0.60 landed crimson at ~15% of print; the 43-island
    // bloom occludes more petal bases and needed 0.84/0.72 for the same share.
    // Solve via the channel-11 mean over three poses (~= crimson print share).
    u_wedgeRim1: { value: 0.84 },
    // Fraction of the half-width the crimson claims at the base, and how soft
    // the crossover is. Softness is in midrib units, so it widens as the petal does.
    //
    // Soft has to be WIDE -- 0.45, not the 0.18 that looks right on paper. The
    // crossover is where the two inks interleave their dots, and at ~400 dots
    // across the bloom a narrow band is only a few dots deep, which quantizes to
    // a torn hard edge rather than a blend. This is the difference between a
    // gradient and a shape cut out of red paper.
    u_wedgeSpan: { value: 0.72 },
    u_wedgeSoft: { value: 0.45 },
    // Spread in where petals turn, from the LUT's per-petal hash. Real bicolours
    // blush to visibly different heights; without this every petal turns at the
    // same place and the bloom grows a colour contour ring.
    u_wedgeTurnAmp: { value: 0.14 },
    u_wedgeStrength: { value: 1.0 },

    // Breeze. u_bloom is 1 - morph influence, so a furled bud does not flutter.
    // The radial ramp is how free a petal is: anchored at the eye, loose at the rim.
    u_time: { value: 0.0 },
    // MODEL space, so the world-space gust scales with the group. The fit solve
    // grew the bloom from 0.62 to ~0.84, which multiplied the travel by 1.35 and
    // took it from "barely there" to visible wobble; 0.013 * 0.62/0.84 restores
    // the ~2-dot peak this was tuned to.
    // 0.0096 moved the rim ~2.6px -- one to two dither cells, quantized to
    // stillness (the same trap the bouquet hit: motion under a cell vanishes).
    // 0.03 moves 5.9% of covered pixels at full gust, matching the footprint
    // the bouquet-era breeze landed on.
    u_windAmp: { value: 0.03 },
    u_windGust: { value: 0.0 },
    u_bloom: { value: 0.0 },
    u_openR0: { value: 0.25 },
    u_openR1: { value: 0.7 },

    u_debugChannel: { value: 0.0 },
  },

  vertexShader: /* glsl */ `
    // Baked per-vertex data. See docs/rose-spec.md for how each channel is derived.
    //   .x petal index / 255   .y rim distance   .z boundary distance   .w occlusion
    attribute vec4 aRose;
    // .x midrib: 0 at the petal's side margins, 1 along its centreline, at every
    // height. The rest is reserved. See rose_mesh.midrib_coordinate.
    attribute vec4 aRose2;

    uniform float u_time;
    uniform float u_windAmp;
    uniform float u_windGust;
    uniform float u_bloom;
    uniform float u_openR0;
    uniform float u_openR1;

    varying vec3 vViewPos;
    varying highp float vPetal;
    varying float vRim;
    varying float vBoundary;
    varying float vAxisR;
    varying float vAO;
    varying float vMidrib;

    // Supplies morphTargetInfluences, morphTargetBaseInfluence and getMorph().
    // Both chunks self-guard on USE_MORPHTARGETS, which the renderer defines
    // whenever geometry.morphAttributes.position exists -- no material flag.
    // They operate on a variable that MUST be named "transformed".
    #include <morphtarget_pars_vertex>

    float hash(float n) {
      return fract(sin(n * 12.9898) * 43758.5453) * 2.0 - 1.0;
    }

    void main() {
      vec3 transformed = position;
      #include <morphtarget_vertex>

      // Decode here rather than per-fragment: petals are separate islands, so
      // every vertex of a petal carries the same byte and the varying is exactly
      // constant across it. The old surface had to floor per-fragment because
      // neighbouring petals shared seam vertices.
      vPetal = floor(aRose.x * 255.0 + 0.5);
      vRim = aRose.y;
      vBoundary = aRose.z;
      vAO = aRose.w;
      vMidrib = aRose2.x;

      // glTF is Y-up, so the bloom axis is +Y and "radial" is the XZ plane.
      // One varying replaces the old vOpen/vFurl pair -- both were spatial
      // regions, and distance from the axis states that directly.
      float axisR = length(transformed.xz);
      vAxisR = axisR;

      // Breeze, re-keyed off the mesh. The old wave travelled along theta, the
      // spiral coordinate, which a sculpt does not have. Three terms reproduce
      // it: azimuth sweeps the gust AROUND the bloom, axisR carries it OUTWARD,
      // and a per-petal hash decorrelates neighbours. That last one used to be
      // impossible -- a hash of the petal index would tear a shared-vertex
      // surface, which is why the old shader needed incommensurate sines.
      float openRamp = smoothstep(u_openR0, u_openR1, axisR);
      float az = atan(transformed.z, transformed.x);
      float phase = az + axisR * 3.0 + hash(vPetal) * 2.0;
      float wave = sin(u_time * 1.3 + phase) * 0.7
                 + sin(u_time * 0.77 + phase * 1.9 + 2.2) * 0.3;
      // Weighted by rim^2 so the margin flutters and the base stays anchored;
      // moving the whole petal reads as jelly, not air.
      float gust = u_windAmp * u_windGust * u_bloom * openRamp * wave * vRim * vRim;

      transformed.y += gust;
      // Lateral half of the gust: swing the rim tangentially by the same arc
      // length, so the flutter isn't purely in and out of the plane.
      float ang = gust * 0.55 / max(axisR, 1e-3);
      float ca = cos(ang);
      float sa = sin(ang);
      transformed.xz = mat2(ca, -sa, sa, ca) * transformed.xz;

      vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
      vViewPos = mvPosition.xyz;
      gl_Position = projectionMatrix * mvPosition;
    }
  `,

  fragmentShader: /* glsl */ `
    uniform vec3 u_lightDir;
    uniform float u_ambient;
    uniform float u_diffuse;
    uniform float u_fill;
    uniform float u_rimStrength;
    uniform float u_depthRef;
    uniform float u_depthLift;
    uniform float u_creaseWidth;
    uniform float u_creaseDepth;
    uniform float u_shadowFloor;
    uniform float u_highlightDensity;
    uniform float u_toneBlack;
    uniform float u_toneWhite;
    uniform float u_toneGamma;
    uniform float u_outlineStart;
    uniform float u_outlineDepth;
    uniform float u_rimInkStart;
    uniform float u_rimInk;
    uniform float u_furlShade;
    uniform float u_furlR0;
    uniform float u_furlR1;
    uniform float u_aoStrength;
    uniform float u_aoGamma;
    uniform float u_baseShade;
    uniform float u_baseShadeSpan;
    uniform float u_bloom;
    uniform float u_petalToneAmp;
    uniform sampler2D u_plateLUT;
    uniform float u_wedgeRim0;
    uniform float u_wedgeRim1;
    uniform float u_wedgeSpan;
    uniform float u_wedgeSoft;
    uniform float u_wedgeTurnAmp;
    uniform float u_wedgeStrength;
    uniform float u_debugChannel;

    // Interleaved gradient noise. This is the ordered screen the PLATE decision
    // is thresholded against, and it must not share a phase with the screen
    // the dither pass thresholds TONE against -- on a shared phase the ink
    // boundary locks to the dot lattice and prints as a hard seam instead of
    // two inks interleaving. IGN is decorrelated from any tiled screen by
    // construction (it was chosen against the Bayer 8x8 and holds against the
    // blue-noise tile) and needs no texture.
    float ign(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    varying vec3 vViewPos;
    varying highp float vPetal;
    varying float vRim;
    varying float vBoundary;
    varying float vAxisR;
    varying float vAO;
    varying float vMidrib;

    float hash(float n) {
      return fract(sin(n * 12.9898) * 43758.5453) * 2.0 - 1.0;
    }

    void main() {
      // Flat normals from screen-space derivatives. This is why the bake ships
      // no NORMAL attribute: faceted shading dithers well and costs nothing.
      vec3 normal = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
      if (!gl_FrontFacing) normal = -normal;

      float ndl = dot(normal, u_lightDir);
      float lambert = max(ndl, 0.0);
      // Half-lambert wrap keeps petal undersides from quantizing to pure void
      float fill = ndl * 0.5 + 0.5;
      vec3 viewDir = normalize(-vViewPos);
      float rim = pow(1.0 - abs(dot(normal, viewDir)), 2.0) * u_rimStrength;

      float rawLuma = u_ambient + u_diffuse * lambert + u_fill * fill + rim;

      // Depth tone: petals in front print lighter than the ones behind them.
      float luma = rawLuma + u_depthLift * (vViewPos.z - u_depthRef);

      // Clamp BEFORE the multiplies below. The lit centre runs well past 1 on
      // its own, so a multiply applied to the raw value gets eaten by headroom.
      luma = clamp(luma, 0.0, 1.0);

      float furl = 1.0 - smoothstep(u_furlR0, u_furlR1, vAxisR);
      luma *= mix(1.0, u_furlShade, furl);

      // Baked occlusion. Grouped here with the furl shade because they answer
      // the same question -- how buried is this fragment -- and placed with
      // deliberate care in the chain:
      //   AFTER the clamp above, or the lit centre's headroom eats the multiply;
      //   BEFORE the tone window, so occlusion participates in the dot-density
      //     mapping and preWindow still describes what the window compares --
      //     the documented debug(1) -> P2/P98 re-solve depends on that;
      //   NEVER after the shadow floor, which would let it punch holes in the
      //     silhouette, a privilege reserved for the outline and rim ink.
      // Multiply rather than subtract: a subtract drives already-dark regions
      // negative, they clamp, and the window then maps a large flat region onto
      // exactly the floor -- the dark-blob failure recorded above.
      // Scaled by u_bloom so a petal wrapped on the outside of the bud is not
      // wearing the shadow it will only have once the bloom is open.
      float ao = pow(vAO, u_aoGamma);
      luma *= mix(1.0, 1.0 - u_aoStrength, ao * u_bloom);

      // Base shade: darken toward the attachment, full brightness by
      // u_baseShadeSpan of the rim field. See the uniform's comment -- this is
      // the only term that puts form on a broad lit petal facing the camera.
      luma *= mix(1.0 - u_baseShade, 1.0, smoothstep(0.0, u_baseShadeSpan, vRim));

      // Snap to the exact integer before hashing. The varying is constant per
      // island in principle, but barycentric interpolation can land a few ULPs
      // off, and this hash is violently sensitive to its input -- unfloored it
      // speckles every petal instead of tinting it.
      float petal = floor(vPetal + 0.5);
      luma += u_petalToneAmp * hash(petal);
      luma = clamp(luma, 0.0, 1.0);

      // Engraved crease toward the petal's own boundary, so overlapping petals
      // separate after quantization. Suppressed near the free margin, where the
      // rim ink below already draws a line and the two would stack into a blob.
      float crease = smoothstep(0.0, u_creaseWidth, vBoundary);
      crease = mix(crease, 1.0, smoothstep(0.8, 1.0, vRim));
      luma *= mix(1.0 - u_creaseDepth, 1.0, crease);

      // Tone window. Runs AFTER the crease so a darkened seam falls out of the
      // bottom of the window and prints as sparse dots -- that is where this
      // bloom's shadow comes from, the raw lambert range being far too narrow.
      // No toon banding: an ordered screen over a continuous gradient is already
      // a halftone, so quantizing first would throw away most of the dot range.
      float preWindow = luma;
      float t = clamp((luma - u_toneBlack) / max(u_toneWhite - u_toneBlack, 1e-4), 0.0, 1.0);
      float windowed = pow(t, u_toneGamma);

      // Lift the shadows off zero. Luma is coverage, so a zero is a HOLE where
      // the sky shows through -- shaded petals would cut the silhouette to
      // pieces. Only the contour below is allowed to reach bare sky.
      luma = mix(u_shadowFloor, u_highlightDensity, windowed);

      float edge = 1.0 - abs(dot(normal, viewDir));
      luma *= 1.0 - u_outlineDepth * smoothstep(u_outlineStart, 1.0, edge);
      luma *= 1.0 - u_rimInk * smoothstep(u_rimInkStart, 1.0, vRim);

      // Plate select: ink is a property of the PETAL, assigned by hand in
      // Blender and baked in. One fetch replaces the old station-threshold
      // solve, along with its measured-CDF fragility.
      vec4 lut = texture2D(u_plateLUT, vec2((petal + 0.5) / 256.0, 0.5));
      float plate = floor(lut.r * 255.0 + 0.5);

      // The V-wedge, laid over the petal's own plate.
      //
      // reach is how far up the petal the crimson still runs: 1 at the base,
      // 0 past the tip. span is how much of the half-width it claims AT THIS
      // HEIGHT. Their product is the V -- wide at the base, narrowing to a
      // midrib stripe, gone before the margin.
      //
      // lut.g gates it off entirely for the calyx, which keeps its flat sage.
      // The gate is "not sage" rather than "is a warm plate" on purpose: bone is
      // most of the bloom's area, and blushing only the warm minority would
      // leave the wedge almost invisible.
      float turn = (lut.b - 0.5) * u_wedgeTurnAmp;
      float reach = 1.0 - smoothstep(u_wedgeRim0 + turn, u_wedgeRim1 + turn, vRim);
      float span = u_wedgeSpan * reach;
      float wedge = smoothstep(1.0 - span, 1.0 - span + u_wedgeSoft, vMidrib) * u_wedgeStrength * lut.g;
      // gl_FragCoord in the scene target IS the low-res texel lattice the dither
      // samples, so the two screens share a grid but not a value.
      plate = mix(plate, ${PLATE_CRIMSON}.0, step(ign(gl_FragCoord.xy), wedge));

      // Debug channel. u_debugChannel is uniform across the draw, so this
      // branch is uniform control flow and costs nothing in production.
      float dbg = 0.0;
      if (u_debugChannel > 0.5) {
        if (u_debugChannel < 1.5) dbg = preWindow;
        else if (u_debugChannel < 2.5) dbg = windowed;
        else if (u_debugChannel < 3.5) dbg = vRim;
        else if (u_debugChannel < 4.5) dbg = vBoundary;
        else if (u_debugChannel < 5.5) dbg = ndl * 0.5 + 0.5;
        else if (u_debugChannel < 6.5) dbg = petal / 255.0;
        else if (u_debugChannel < 7.5) dbg = vAxisR;
        else if (u_debugChannel < 8.5) dbg = rawLuma;
        else if (u_debugChannel < 9.5) dbg = vAO;
        else if (u_debugChannel < 10.5) dbg = vMidrib;
        else dbg = wedge;
      }

      gl_FragColor = vec4(clamp(luma, 0.0, 1.0), plate * (1.0 / 15.0), clamp(dbg, 0.0, 1.0), 1.0);
    }
  `,
};
