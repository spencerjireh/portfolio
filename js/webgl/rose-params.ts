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
export const PLATE_CRIMSON = 3;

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
 * Table depth: the sheet lies ON the table, so the two are not at the same
 * distance from the reader. The camera translates a few hundredths of a
 * world unit with the pointer (and lifts slightly with scroll). The bloom
 * itself recovers ROSE_FOLLOW of that travel (applyRoseOffset in
 * three-manager.ts), so it sits nearly still while the branch -- at a real
 * scene depth, not counter-shifted -- carries the parallax. Quieting the
 * bloom by shrinking camera travel instead would kill the layering: the
 * bloom-to-branch differential has to clear a 2px dither cell or the whole
 * effect quantizes to stillness.
 *
 * The budget: the bloom's residual (1 - ROSE_FOLLOW) x (Y + SCROLL_Y) is the
 * only tenant of the fit solve's FILL slack (~0.057 world at the binding
 * wall) -- the lean is budgeted INSIDE the solve's pose sweep instead, and
 * the breeze inside HULL_PAD. Keep it that way.
 */
export const PARALLAX = {
  /** World units of camera travel at full pointer deflection. */
  X: 0.018,
  Y: 0.014,
  /** World units of camera lift at one viewport of scroll. */
  SCROLL_Y: 0.012,
  SCROLL_TAU_S: 0.25,
  /** Fraction of the camera shift the bloom follows (recovers). */
  ROSE_FOLLOW: 0.75,
} as const;

/**
 * The hand: the bloom leans AWAY from the pointer as one rigid object and
 * springs back. Whole-object rotation, not a vertex field -- the dither
 * quantizes small incoherent motion into churning dots, and only a large
 * coherent silhouette change reads through it. The spring is mildly
 * underdamped (zeta ~0.64) so the settle carries a hint of overshoot.
 *
 * MAX is budgeted INSIDE the fit solve: applyFit's worst-case pose sweep
 * grows by it, so the bloom sizes itself such that a full lean can never
 * reach a wall. The dial for a smaller fit cost is MAX -- never HULL_PAD.
 *
 * NEAR/FAR are in viewport-height units of pointer distance from the bloom's
 * anchor: full effect inside NEAR (ramping through zero AT the anchor, or
 * the direction flip there would jitter), fading to nothing by FAR so a
 * pointer parked over the sheet leaves the flower alone.
 */
export const LEAN = {
  /** Whole-bloom tilt at full proximity, radians. */
  MAX: 0.07,
  /** Spring stiffness (1/s^2) and damping (1/s). */
  K: 30,
  C: 7,
  NEAR: 0.12,
  FAR: 0.45,
} as const;

/**
 * The branch: one large leafed cane (assets/branch.glb, grown by
 * scripts/scaffold/make_branch_blend.py and baked like the bloom), hung
 * behind the bloom at a real scene depth so the camera parallax layers it
 * against the nearly-still flower. Frame-anchored: it enters from the
 * top-right corner and exits the frame, which is what makes it read as a
 * branch of a larger plant rather than a floating fragment.
 */
export const BRANCH = {
  /** Scene depth. Behind the bloom; camera sits at z=6, far plane at 9. */
  Z: -1.6,
  /** Anchor of the branch group, bottom-left-origin NDC at depth Z. */
  NDC_X: 0.86,
  NDC_Y: 0.88,
  /** World scale. Constant, NOT the fit scale: the branch is anchored to the
   *  frame, and frame height in world units never changes. */
  SCALE: 1.1,
  /** Group tumble [x, y, z] radians; the blend is authored flat. */
  ROT: [0.2, -0.12, -0.35],
  /** Leaf flutter: above the old litter's 0.01, under the bloom's 0.03. */
  WIND_AMP: 0.012,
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
 * Gust envelope in [0, 1]. Cubed half-sines give a slow swell and a long
 * quiet between gusts; a raw sine would breathe in and out forever with no
 * rest, which reads as mechanical.
 */
export function gustEnvelope(elapsedS: number): number {
  const a = Math.max(0, Math.sin((2 * Math.PI * elapsedS) / WIND.PERIOD_A_S));
  const b = Math.max(0, Math.sin((2 * Math.PI * elapsedS) / WIND.PERIOD_B_S + 1.3));
  return 0.62 * a ** 3 + 0.38 * b ** 3;
}
