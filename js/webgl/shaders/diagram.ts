/**
 * Diagram G-buffer
 *
 * The line drawing under the plate is not drawn -- it is DETECTED. The same
 * bloom is rendered a second time through this fragment stage, which writes
 * what an engraver needs to find the lines: which petal a fragment belongs to
 * (.r, petal + 1 so the cleared background stays 0), how far along the view
 * axis it sits (.g/.b, 16 bits packed, normalized over the bloom's own span),
 * and whether it lies on a midrib (.a, a screen-space hairline). The composite
 * pass (dither.ts) reads neighbours and inks a pixel where the petal changes,
 * where the depth folds, or where the midrib runs.
 *
 * The vertex stage is the rose's own, verbatim: morph, breeze, the varyings.
 * Both materials share one uniforms object (ThreeManager), so the diagram is
 * the identical deformed bloom in the same pose, only framed differently via
 * the diagram camera's zoom.
 */

export const diagramShader = {
  uniforms: {
    /** (near limit, span) of -viewZ over the bloom; set by ThreeManager.applyFit. */
    u_depthRange: { value: [3.0, 6.0] as [number, number] },
    /** Midrib hairline width in screen pixels. */
    u_midribWidthPx: { value: 1.0 },
    /** The hairline stops before the margin, like the wedge does. */
    u_midribRimMax: { value: 0.9 },
  },

  fragmentShader: /* glsl */ `
    uniform vec2 u_depthRange;
    uniform float u_midribWidthPx;
    uniform float u_midribRimMax;

    varying vec3 vViewPos;
    varying highp float vPetal;
    varying float vRim;
    varying float vMidrib;

    void main() {
      // Distance from the camera along the view axis, 0 at the bloom's nearest
      // reach and 1 at its farthest. 8 bits was ~70 levels across the bloom;
      // two bytes make the fold test in the composite meaningful.
      float d = clamp((-vViewPos.z - u_depthRange.x) / u_depthRange.y, 0.0, 1.0);
      vec2 e = fract(d * vec2(1.0, 255.0));
      e.x -= e.y / 255.0;

      // vMidrib is a ridge (1 on the centreline, 0 at the side margins), so the
      // line is where 1 - vMidrib falls within one pixel's worth of its slope.
      float hair = step(1.0 - vMidrib, u_midribWidthPx * fwidth(vMidrib)) * step(vRim, u_midribRimMax);

      gl_FragColor = vec4((vPetal + 1.0) / 255.0, e.x, e.y, hair);
    }
  `,
};
