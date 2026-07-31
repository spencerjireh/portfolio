/**
 * Nylander rose shape parameters for the single specimen bloom.
 * Lives in its own module so three-manager and scene-controller can both
 * import it without circular dependencies.
 */

const PI = Math.PI;

export interface RoseParams {
  /** Identity for change detection ('hero') */
  id: string;
  /** Outer end of the spiral (radians) */
  thetaMin: number;
  /** Inner furled end of the spiral (radians) */
  thetaMax: number;
  /** Petal scallops per 2π of theta (Nylander's 3.6) */
  density: number;
  /** C in phi = ½π·e^(−θ/Cπ); larger = flatter, more open bloom */
  decay: number;
  /** Monograph plate reference shown in the caption */
  plate: string;
}

/**
 * The one permanent rose: Nylander's original figures. The bouquet had
 * compressed these into a compact mound center (13π, d=2.4) that read as a
 * gray dome once it stood alone -- the full spiral is what gives a solo
 * specimen its petal structure.
 * These must stay in sync with roseShader's default uniforms; ThreeManager
 * applies them at construction so this file is the one place they live.
 */
export const HERO_ROSE: RoseParams = {
  id: 'hero',
  thetaMin: -2 * PI,
  thetaMax: 15 * PI,
  density: 3.6,
  decay: 8,
  plate: 'PL. I',
};

export const DEFAULT_ROSE: RoseParams = HERO_ROSE;

/**
 * Spot inks, raw sRGB components /255. Chosen light enough to survive
 * quantization against the void.
 */
export const INK_MADDER = [0.753, 0.42, 0.357] as const; // #C06B5B
export const INK_SAGE = [0.561, 0.627, 0.541] as const; // #8FA08A
export const INK_OCHRE = [0.749, 0.627, 0.353] as const; // #BFA05A
export const INK_PLUM = [0.604, 0.42, 0.494] as const; // #9A6B7E
export const INK_INDIGO = [0.435, 0.482, 0.612] as const; // #6F7B9C

/**
 * Plate separation: the rose prints in six tonal bands, each in its own ink,
 * indexed 0 (deepest shadow) to 5 (highlight). The print is LIGHT-KEYED --
 * bone is the majority plate, holding the lit petal faces, with plum carrying
 * the shading beneath it and the warm inks confined to the recesses. Sage
 * stays at the bottom, covering least area.
 * Index order must match the dither shader's decode chain; see the comment
 * there for why plum and ochre are not in strict cool-to-warm order.
 */
export const BAND_COUNT = 6;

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
