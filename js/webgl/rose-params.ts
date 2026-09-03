/**
 * Constants for the sculpted rose specimen.
 *
 * Lives in its own module so three-manager, scene-controller, the loader and the
 * caption UI can all import it without circular dependencies. Shape now comes
 * from rose.blend via `npm run bake` -- see docs/rose-spec.md -- so what remains
 * here is pose, palette, and motion.
 */

/**
 * Caption content, authored in Blender and carried through the bake in the
 * glTF extras. The bloom's geometry no longer comes from a formula, so there is
 * no equation to print; the plate line is the user's own.
 */
export interface RoseSpec {
  /** Monograph plate reference, e.g. 'PL. I' */
  plate: string;
  /** Species line shown above the plate mark */
  caption: string;
}

/** Shown if the mesh never lands. The caption only reveals once a rose exists, so this is belt-and-braces. */
export const FALLBACK_SPEC: RoseSpec = {
  plate: 'PL. I',
  caption: 'Rosa × odorata',
};

/**
 * Spot inks, raw sRGB components /255. Chosen light enough to survive
 * quantization against the void.
 *
 * Ink is keyed to PETAL IDENTITY, not to tone: a petal owns its plate. That is
 * the constraint that makes a hue choice safe. The print carried six inks once,
 * keyed to tone, and spread across a tonal ramp they read as a rainbow -- the
 * green in particular landed as an olive stain on whichever petals happened to
 * be darkest, because the plate boundaries were contour lines of luma running
 * ACROSS forms.
 *
 * Sage is the return of a green on those terms: confined to the calyx, low
 * chroma, and unable to leak onto a petal because the petal owns its plate.
 *
 * Crimson is the exception, and a deliberate one. It is not assigned per petal;
 * the wedge in shaders/rose.ts paints it from the petal's own GEOMETRY -- deep
 * at the base along the midrib, gone by the margin. That still keeps colour off
 * the lighting: a wedge cannot flicker in the breeze or swing with the spin,
 * because the field it reads is baked into the mesh. It is also the darkest ink
 * by a distance, so watch it against the void where the print is already sparse.
 */
export const INK_ROSE = [0.808, 0.576, 0.518] as const; // #CE9384
export const INK_MADDER = [0.753, 0.42, 0.357] as const; // #C06B5B
export const INK_SAGE = [0.639, 0.682, 0.584] as const; // #A3AE95
export const INK_CRIMSON = [0.686, 0.294, 0.275] as const; // #AF4B46

/**
 * Plate separation: a chromolithograph stone, not a tonal separation.
 *
 * CANONICAL ORDER -- docs/rose-spec.md section 1 is the table this must match:
 *
 *   0 = rose   1 = madder   2 = sage   3 = crimson   4 = bone
 *
 * The same order is restated in shaders/dither.ts (the decode chain),
 * rose-mesh.ts, rose-probe.ts, scripts/bake_mesh.py, scripts/lib/rose-glb.mjs
 * and blender/addons/rose_tools/ops.py. It cannot be shared across the
 * Python/JS/GLSL boundary, so those sites all name this comment.
 *
 * BONE MUST STAY LAST. The dither chain's final `step` is a fallthrough, so an
 * out-of-range index degrades to the majority plate rather than to an accent.
 *
 * Bone dominates by a wide margin, with the warm inks as accents on a minority
 * of petals and sage on the calyx. There are no thresholds to solve any more:
 * the old station-based edges were fitted to a measured area CDF and were
 * violently sensitive (0.404 -> 0.406 swung bone coverage 71% -> 57%).
 * Composition is a modelling decision.
 */
export const PLATE_COUNT = 5;
export const PLATE_SAGE = 2;
export const PLATE_CRIMSON = 3;
export const PLATE_BONE = 4;

/**
 * Specimen pose.
 *
 * TILT_X is NEGATIVE to tip the bloom's face toward the camera. The old
 * parametric rose sat shallow (-0.35) because it was a flat rosette with
 * nothing underneath worth showing. The sculpt has a calyx and receptacle, so
 * the pose opens up to three-quarter and fans the sepals below the outer whorl.
 *
 * Tilt is very nearly free, which the comment here used to deny. It claimed
 * that raising |TILT_X| shrinks the bloom via the fit solve. That was written
 * for the old flat parametric rosette and is not true of a bloom with depth:
 * measured on this mesh, the vertical requirement FALLS as it tilts (0.801 at
 * pitch 0.691, 0.720 at 1.011), because a squat disc loses vertical silhouette
 * faster than it gains depth toward the camera. Pick the angle for the form.
 *
 * The small screen-space roll keeps the silhouette off bilateral symmetry.
 */
export const POSE = {
  // 50 degrees, inside the 45-55 the spec asks for. -0.55 was fitted to a bloom
  // whose heart splayed flat across the silhouette, where looking further into
  // the flower only exposed the defect; with the whorls nested into a real cone
  // the oblique view is what the form is for, and it is what puts the calyx on
  // screen at all.
  TILT_X: -0.87,
  ROLL_Z: 0.14,
} as const;

/** Scroll -> rotation boost, the one kinetic moment in the piece. */
export const SCROLL = {
  /** Scroll px/s -> rotation boost */
  ROT_GAIN: 0.004,
  BOOST_MAX: 4,
  DECAY_TAU_S: 0.5,
} as const;

/**
 * Precession: the spin axis itself traces a slow cone, so the silhouette
 * actually changes over a revolution. A pure z-spin on a near-symmetric
 * bloom reads as static no matter how fast it turns.
 */
export const PRECESS = {
  /** Half-angle of the cone (radians) */
  AMPLITUDE: 0.13,
  /** Seconds per full circuit of the cone */
  PERIOD_S: 44,
} as const;

/**
 * Breeze. Gusts arrive in waves rather than blowing continuously; the whole
 * bloom nods a beat AFTER the petals start moving, which is the part that
 * reads as air rather than wobble. Tuned to "barely there": peak rim travel
 * is about two dither dots.
 *
 * Rim travel lives in shaders/rose.ts as u_windAmp, in MODEL space -- there was
 * an AMPLITUDE here too, read by nothing, which is exactly the sort of dial that
 * gets tuned for an hour with no effect. Removed rather than wired: it would
 * have to be re-divided by the fit scale on every resize to mean anything.
 */
export const WIND = {
  /** Whole-bloom nod at full gust (radians) */
  NOD: 0.011,
  /** Seconds the nod trails the petals by */
  NOD_LAG_S: 0.9,
  /** Two incommensurate gust periods, so the breeze never feels metronomic */
  PERIOD_A_S: 12,
  PERIOD_B_S: 17,
} as const;

/**
 * The page. Paper is the ground AND the bone ink: the rose is the paper showing
 * through the blue, the way the clouds are in the 1930 International Atlas of
 * Clouds this spread is drawn from. Mirrors --bone in css/design-tokens.css;
 * change both.
 */
export const PAPER = [0.945, 0.925, 0.863] as const; // #F1ECDC
/** The diagram's hairline ink. Mirrors --ink. */
export const INK_LINE = [0.063, 0.055, 0.043] as const; // #100E0B

/**
 * The sky the plate is printed on: deep at the head of the figure, paler at
 * its foot, with cloud tone lifting toward paper. LOWER mirrors --sky and
 * UPPER --sky-deep (the CSS placeholder before the first frame). DRIFT is in
 * texture repeats per second along each axis; STRETCH squeezes the noise
 * horizontally so the tone reads as cirrus rather than blobs.
 */
export const SKY = {
  LOWER: [0.718, 0.816, 0.894] as const, // #B7D0E4
  UPPER: [0.498, 0.651, 0.784] as const, // #7FA6C8
  CLOUD: 0.45,
  DRIFT: [0.004, 0.0007] as const,
  STRETCH: 0.25,
} as const;

/** The line diagram's detection dials; see shaders/diagram.ts and dither.ts. */
export const DIAGRAM = {
  /** Second-difference depth threshold for a fold line inside one petal. */
  FOLD_THRESHOLD: 0.012,
  MIDRIB_WIDTH_PX: 1.0,
  MIDRIB_RIM_MAX: 0.9,
} as const;

/**
 * How the bloom sits in its figure. FILL is the ONLY size dial: how much of
 * the box the worst-case silhouette claims. SHIFT_Y lifts the optical centre a
 * touch above the geometric one.
 */
export const FIT = {
  FILL: 0.97,
  SHIFT_Y: 0.05,
} as const;

/**
 * Gust envelope in [0, 1]. Cubed half-sines give a slow swell and a long
 * quiet between gusts; a raw sine would breathe in and out forever with no
 * rest, which reads as mechanical.
 */
export function gustEnvelope(elapsedS: number): number {
  const a = Math.max(0, Math.sin((2 * Math.PI * elapsedS) / WIND.PERIOD_A_S));
  const b = Math.max(0, Math.sin((2 * Math.PI * elapsedS) / WIND.PERIOD_B_S + 1.3));
  return 0.62 * a ** 3 + 0.38 * b ** 3;
}
