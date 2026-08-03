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
 * Four inks. Ink is keyed to PETAL IDENTITY, not to tone: each petal prints in
 * one flat ink edge to edge and the Bayer dot density alone shades it. That is
 * the constraint that makes a hue choice safe. The print carried six inks once,
 * keyed to tone, and spread across a tonal ramp they read as a rainbow -- the
 * green in particular landed as an olive stain on whichever petals happened to
 * be darkest, because the plate boundaries were contour lines of luma running
 * ACROSS forms.
 *
 * Sage is the return of a green on those terms: confined to the calyx, low
 * chroma, and unable to leak onto a petal because the petal owns its plate.
 */
export const INK_ROSE = [0.808, 0.576, 0.518] as const; // #CE9384
export const INK_MADDER = [0.753, 0.42, 0.357] as const; // #C06B5B
export const INK_SAGE = [0.639, 0.682, 0.584] as const; // #A3AE95

/**
 * Plate separation: each island prints in ONE flat ink, assigned BY HAND via
 * Blender material slots and baked into the mesh -- a chromolithograph stone,
 * not a tonal separation.
 *
 * Index order must match the dither shader's decode chain:
 * 0 = rose, 1 = madder, 2 = sage, 3 = bone.
 *
 * Bone is the dominant plate by a wide margin, with the warm inks as accents on
 * a minority of petals and sage on the calyx. There are no thresholds to solve
 * any more: the old station-based edges were fitted to a measured area CDF and
 * were violently sensitive (0.404 -> 0.406 swung bone coverage 71% -> 57%).
 * Composition is now a modelling decision.
 */
export const PLATE_COUNT = 4;

/**
 * Specimen pose.
 *
 * TILT_X is NEGATIVE to tip the bloom's face toward the camera. The old
 * parametric rose sat shallow (-0.35) because it was a flat rosette with
 * nothing underneath worth showing. The sculpt has a calyx and receptacle, so
 * the pose opens up to three-quarter and fans the sepals below the outer whorl.
 *
 * PROVISIONAL: the exact angle can only be set against the real mesh. It is
 * coupled -- raising |TILT_X| raises the worst-case pitch in the fit solve,
 * which raises nearExtent, which SHRINKS fitScale. The bloom gets smaller as
 * you tilt it, so TILT_X, ROSE_SCALE, ROSE_CENTER_NDC_X and ROSE_SHIFT_Y have
 * to be tuned as one group.
 *
 * The small screen-space roll keeps the silhouette off bilateral symmetry.
 */
export const POSE = {
  // -0.55 measured against the generated bloom. -0.85 was tried and looks down
  // INTO the flower, splaying the heart across the silhouette; shallower keeps
  // the whorls concentric while still fanning the sepals below the outer petals.
  TILT_X: -0.55,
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
 * AMPLITUDE keeps its meaning across the geometry swap because the bake
 * normalizes the bloom's radius and ROSE_SCALE is unchanged -- world units per
 * dot are the same as they were.
 */
export const WIND = {
  /** Rim travel at full gust, world units (~2 dots at the current fit scale) */
  AMPLITUDE: 0.013,
  /** Whole-bloom nod at full gust (radians) */
  NOD: 0.011,
  /** Seconds the nod trails the petals by */
  NOD_LAG_S: 0.9,
  /** Two incommensurate gust periods, so the breeze never feels metronomic */
  PERIOD_A_S: 12,
  PERIOD_B_S: 17,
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
