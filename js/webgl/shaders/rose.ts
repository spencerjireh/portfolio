/**
 * Rose print shader.
 *
 * Draws the sculpted bloom (assets/rose.glb, see docs/rose-spec.md) as a
 * chromolithograph separation. This shader does NOT output colour -- it writes a
 * G-buffer that the dither pass resolves into flat spot inks:
 *
 *   .r  tone, thresholded against the Bayer screen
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
    u_depthRef: { value: -3.0 },
    u_depthLift: { value: 0.85 },

    // Engraved crease, keyed to distance from the petal's own boundary. On the
    // old fused surface this could only find the seam between scallops; with
    // separate islands it draws every petal's contour.
    u_creaseWidth: { value: 0.4 },
    u_creaseDepth: { value: 0.68 },

    // Darkest printable band: bone-on-void has no gray, so a zero band is a
    // hole in the silhouette rather than a shadow.
    u_shadowFloor: { value: 0.3 },
    // Densest printable band, deliberately under 1.0. At exactly 1.0 every
    // Bayer cell passes and the majority plate prints as flat unbroken ink --
    // the largest region of the bloom loses its halftone.
    u_highlightDensity: { value: 0.88 },

    // Tone window: normalize luma into [black, white], then gamma. Its only job
    // is shaping the dot-density curve within a petal, so it is wide and
    // near-linear.
    //
    // Measured against the generated bloom (scripts/make_rose_blend.py).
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
    u_toneBlack: { value: 0.09 },
    u_toneWhite: { value: 0.83 },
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

    // Furl occlusion: the wound centre sits deep in its own well. Without it the
    // depth lift prints the eye as the brightest thing on the plate, purely
    // because it leans nearest the camera -- a flare where a rose has its
    // deepest shadow. Radii are fractions of the bloom's radial extent.
    u_furlShade: { value: 0.62 },
    u_furlR0: { value: 0.05 },
    u_furlR1: { value: 0.25 },

    // Per-petal tone jitter, in luma. Geometry alone cannot separate the outer
    // whorl -- those petals lie nearly flat and shade almost identically. Giving
    // each its own tone is what an engraver does anyway: the plate separates
    // forms by assigning them tones, not by simulating light.
    u_petalToneAmp: { value: 0.05 },

    // Per-petal plate table, 256x1 RGBA8, R = plate index. A texture rather than
    // a uniform array because the index comes from a vertex attribute.
    u_plateLUT: { value: null as THREE.Texture | null },

    // Breeze. u_bloom is 1 - morph influence, so a furled bud does not flutter.
    // The radial ramp is how free a petal is: anchored at the eye, loose at the rim.
    u_time: { value: 0.0 },
    u_windAmp: { value: 0.013 },
    u_windGust: { value: 0.0 },
    u_bloom: { value: 0.0 },
    u_openR0: { value: 0.25 },
    u_openR1: { value: 0.7 },

    u_debugChannel: { value: 0.0 },
  },

  vertexShader: /* glsl */ `
    // Baked per-vertex data. See docs/rose-spec.md for how each channel is derived.
    //   .x petal index / 255   .y rim distance   .z boundary distance   .w spare
    attribute vec4 aRose;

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
    uniform float u_petalToneAmp;
    uniform sampler2D u_plateLUT;
    uniform float u_debugChannel;

    varying vec3 vViewPos;
    varying highp float vPetal;
    varying float vRim;
    varying float vBoundary;
    varying float vAxisR;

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

      // Lift the shadows off the void. Bone-on-black means a zero is a HOLE --
      // shaded petals would cut the silhouette to pieces. Only the contour below
      // is allowed to reach true void.
      luma = mix(u_shadowFloor, u_highlightDensity, windowed);

      float edge = 1.0 - abs(dot(normal, viewDir));
      luma *= 1.0 - u_outlineDepth * smoothstep(u_outlineStart, 1.0, edge);
      luma *= 1.0 - u_rimInk * smoothstep(u_rimInkStart, 1.0, vRim);

      // Plate select: ink is a property of the PETAL, assigned by hand in
      // Blender and baked in. One fetch replaces the old station-threshold
      // solve, along with its measured-CDF fragility.
      float plate = floor(texture2D(u_plateLUT, vec2((petal + 0.5) / 256.0, 0.5)).r * 255.0 + 0.5);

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
        else dbg = rawLuma;
      }

      gl_FragColor = vec4(clamp(luma, 0.0, 1.0), plate * (1.0 / 15.0), clamp(dbg, 0.0, 1.0), 1.0);
    }
  `,
};
