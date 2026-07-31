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
 * indexed 0 (deepest shadow) to 5 (highlight). The ramp runs cool to warm --
 * shadows blue-green, the body madder, lit faces ochre, highlights bone --
 * so five inks read as one print rather than five arbitrary colors.
 * Index order must match the dither shader's decode chain.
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
