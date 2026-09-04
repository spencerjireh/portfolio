/**
 * Rose print probe -- DEV ONLY.
 *
 * Every tone constant in the rose shader was solved against a measured
 * distribution, and the tool that measured it lived outside the repo. Swapping
 * the geometry invalidates all of them at once: a sculpted mesh with real
 * occlusion has nothing in common with a parametric surface's luma histogram.
 * This is that tool, brought in-tree.
 *
 * The rose shader writes a G-buffer, not a picture, so a readback of the scene
 * target gives exact answers rather than eyeballed ones: .r is tone before
 * dithering, .g is the plate, .b is whichever debug channel is selected, and .a
 * is a coverage mask. One read yields all four.
 *
 * Tree-shaken out of production: the only call site is guarded by
 * import.meta.env.DEV, so this module never reaches the bundle.
 *
 *   __rose.help()
 *   __rose.measure()
 *   __rose.debug(1); __rose.measure()        // re-solve the tone window
 *   __rose.sweep('u_toneWhite', 0.3, 0.8, 6)
 *   __rose.set('u_creaseDepth', 0.5)
 *   __rose.plate(12, 1)                      // petal 12 -> madder
 *   __rose.screen('cluster8')                // print through another screen
 *   __rose.freeze(0.9); __rose.resume()      // hold a pose for a capture
 *   __rose.set('u_skyCloud', 0.7)            // the sky and the diagram are plain dither uniforms
 */

import type * as THREE from 'three';
import type { SceneController } from './scene-controller';
import { DEBUG_CHANNEL } from './shaders/rose';
import { SCREENS, type ScreenName } from './shaders/screens.generated';
import type { ThreeManager } from './three-manager';

// Canonical order; see rose-params.ts. An unlisted plate is DROPPED from the
// stats below rather than reported, so a missing name here makes that ink's
// area silently vanish from every measurement.
const PLATE_NAMES = ['rose', 'madder', 'sage', 'crimson', 'bone'];
// One histogram bin per reachable dot density, capped so the sparkline fits.
const MAX_BINS = 64;
const BLOCKS = ' ▁▂▃▄▅▆▇█';

interface PlateStats {
  name: string;
  share: number;
  p5: number;
  p50: number;
  p95: number;
}

export interface RoseMeasurement {
  covered: number;
  coverage: number;
  plates: PlateStats[];
  histogram: number[];
  clippedHigh: number;
  clippedLow: number;
  debugChannel: number;
  debugP2: number;
  debugP98: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i] / 255;
}

function sparkline(counts: number[]): string {
  const max = Math.max(...counts, 1);
  return counts.map((c) => BLOCKS[Math.min(BLOCKS.length - 1, Math.round((c / max) * (BLOCKS.length - 1)))]).join('');
}

function findUniform(tm: ThreeManager, name: string): THREE.IUniform | null {
  return tm.roseMaterial.uniforms[name] ?? tm.ditherMaterial.uniforms[name] ?? null;
}

export function installRoseProbe(tm: ThreeManager, sc: SceneController): void {
  const read = (): { data: Uint8Array; width: number; height: number } | null => {
    const target = tm.plateTarget;
    if (!target) return null;
    tm.render();
    const { width, height } = target;
    const data = new Uint8Array(width * height * 4);
    tm.renderer.readRenderTargetPixels(target, 0, 0, width, height, data);
    return { data, width, height };
  };

  const measure = (log = true): RoseMeasurement | null => {
    const frame = read();
    if (!frame) return null;
    const { data, width, height } = frame;

    const levels = SCREENS[tm.getScreen()].size ** 2;
    const BINS = Math.min(MAX_BINS, levels);
    const histogram = new Array(BINS).fill(0);
    const perPlate: number[][] = PLATE_NAMES.map(() => []);
    const debugValues: number[] = [];
    let covered = 0;
    let clippedHigh = 0;
    let clippedLow = 0;

    const u = tm.roseMaterial.uniforms;
    // The shader's last step maps tone into [shadowFloor, highlightDensity].
    // Pinned at the top means flat unbroken ink. Since 2026-09-04 that is the
    // GOAL in the lit petals, not a defect -- read clippedHigh as a coverage
    // statistic (how much of the bloom prints solid) rather than as a warning.
    // clippedLow is still the one to watch: it is where the silhouette starts
    // breaking into islands.
    const hi = Math.round((u.u_highlightDensity.value as number) * 255) - 1;
    const lo = Math.round((u.u_shadowFloor.value as number) * 255) + 1;

    for (let i = 0; i < data.length; i += 4) {
      // Coverage comes from alpha: the target clears to zero alpha and the rose
      // writes 1, so this is exact rather than a luma threshold that would also
      // catch genuinely dark petals.
      if (data[i + 3] !== 255) continue;
      covered++;
      const tone = data[i];
      histogram[Math.min(BINS - 1, (tone * BINS) >> 8)]++;
      if (tone >= hi) clippedHigh++;
      if (tone <= lo) clippedLow++;
      const plate = Math.round((data[i + 1] / 255) * 15);
      if (plate >= 0 && plate < PLATE_NAMES.length) perPlate[plate].push(tone);
      debugValues.push(data[i + 2]);
    }

    if (covered === 0) {
      if (log) console.warn('[rose] nothing on screen -- has the mesh loaded?');
      return null;
    }

    const plates: PlateStats[] = perPlate.map((values, i) => {
      values.sort((a, b) => a - b);
      return {
        name: PLATE_NAMES[i],
        share: values.length / covered,
        p5: percentile(values, 5),
        p50: percentile(values, 50),
        p95: percentile(values, 95),
      };
    });

    debugValues.sort((a, b) => a - b);
    const result: RoseMeasurement = {
      covered,
      coverage: covered / (width * height),
      plates,
      histogram,
      clippedHigh: clippedHigh / covered,
      clippedLow: clippedLow / covered,
      debugChannel: u.u_debugChannel.value as number,
      debugP2: percentile(debugValues, 2),
      debugP98: percentile(debugValues, 98),
    };

    if (log) {
      const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
      console.log(
        `%c[rose] ${covered.toLocaleString()} covered texels (${pct(result.coverage)} of plate)`,
        'font-weight:bold',
      );
      console.log(`  tone  ${sparkline(histogram)}`);
      console.log(`        0${' '.repeat(BINS - 2)}1   (${BINS} bins over ${levels} screen levels)`);
      console.table(
        plates.map((p) => ({
          plate: p.name,
          area: pct(p.share),
          p5: p.p5.toFixed(3),
          p50: p.p50.toFixed(3),
          p95: p.p95.toFixed(3),
        })),
      );
      console.log(`  solid     ${pct(result.clippedHigh)} at full ink, ${pct(result.clippedLow)} at the shadow floor`);
      if (result.debugChannel > 0) {
        console.log(
          `  channel ${result.debugChannel}  P2 ${result.debugP2.toFixed(3)}  P98 ${result.debugP98.toFixed(3)}` +
            (result.debugChannel === DEBUG_CHANNEL.PRE_WINDOW
              ? '   <- set u_toneBlack/u_toneWhite to these to use the full dot range'
              : ''),
        );
      }
    }
    return result;
  };

  const api = {
    /** Write any rose or dither uniform and repaint. */
    set(name: string, value: number | number[]): void {
      const uniform = findUniform(tm, name);
      if (!uniform) {
        console.warn(`[rose] no uniform named ${name}`);
        return;
      }
      if (Array.isArray(value) && uniform.value?.fromArray) {
        uniform.value.fromArray(value);
      } else {
        uniform.value = value;
      }
      tm.render();
    },

    get(name: string): unknown {
      return findUniform(tm, name)?.value;
    },

    /** Select what the .b channel carries. 0 off, 1 raw luma, 2 windowed, ... */
    debug(channel: number): void {
      tm.roseMaterial.uniforms.u_debugChannel.value = channel;
      tm.render();
    },

    /** Reassign one petal's ink. 0 rose, 1 madder, 2 sage, 3 crimson, 4 bone. */
    plate(petal: number, plate: number): void {
      tm.setPetalPlate(petal, plate);
      tm.render();
    },

    measure,

    /**
     * Print through another screen from the registry, or list them. The
     * default ships; the rest are the screen study's candidates.
     */
    screen(name?: ScreenName): void {
      const names = Object.keys(SCREENS) as ScreenName[];
      if (!name) {
        console.log(`[rose] screen: ${tm.getScreen()}  (available: ${names.join(', ')})`);
        return;
      }
      if (!names.includes(name)) {
        console.warn(`[rose] no screen named ${name}; try ${names.join(', ')}`);
        return;
      }
      tm.setScreen(name);
      tm.render();
    },

    /** Stop the loop and hold one pose, so captures are comparable. */
    freeze(rad = 0): void {
      sc.stop();
      tm.setRotation(rad);
      tm.render();
    },

    /** Let the loop run again after freeze(). */
    resume(): void {
      sc.start();
    },

    /**
     * Retune the pointer tilt's peak, radians. Re-solves the fit, because the
     * swing is budgeted inside posedHull -- a wider tilt is paid for out of the
     * bloom's size, and the DEV line applyFit logs is where to read the cost.
     * 0.055 ships; 0.08 is the next step up if it reads as dead.
     */
    tilt(max: number): void {
      tm.setTiltMax(max);
      tm.render();
    },

    /**
     * Step a uniform and measure at each stop. This is what replaces solving a
     * threshold off a CDF by hand -- read the table, pick the value.
     */
    sweep(name: string, from: number, to: number, steps = 8): void {
      const uniform = findUniform(tm, name);
      if (!uniform) {
        console.warn(`[rose] no uniform named ${name}`);
        return;
      }
      const original = uniform.value;
      const rows: Record<string, string>[] = [];
      for (let i = 0; i < steps; i++) {
        const value = from + ((to - from) * i) / Math.max(steps - 1, 1);
        uniform.value = value;
        const m = measure(false);
        if (!m) break;
        rows.push({
          [name]: value.toFixed(4),
          fullInk: `${(m.clippedHigh * 100).toFixed(1)}%`,
          floor: `${(m.clippedLow * 100).toFixed(1)}%`,
          ...Object.fromEntries(m.plates.map((p) => [p.name, p.p50.toFixed(3)])),
        });
      }
      uniform.value = original;
      tm.render();
      console.table(rows);
    },

    help(): void {
      console.log(
        [
          'rose probe',
          '  __rose.measure()                     ink shares, tone histogram, clipping',
          '  __rose.debug(n)                      .b channel: ' +
            Object.entries(DEBUG_CHANNEL)
              .map(([k, v]) => `${v}=${k.toLowerCase()}`)
              .join(' '),
          '  __rose.set(name, value)              write any rose/dither uniform',
          '  __rose.get(name)',
          '  __rose.sweep(name, from, to, steps)  step a uniform, measure each stop',
          '  __rose.plate(petal, plate)           0 rose, 1 madder, 2 sage, 3 crimson, 4 bone',
          '  __rose.screen(name?)                 print through another screen; no arg lists them',
          '  __rose.freeze(rad?) / __rose.resume() hold one pose for a capture',
          '  __rose.tilt(max)                     pointer tilt peak in radians; refits',
          '  the sky: set u_sky / u_skyDeep [r,g,b], u_skyCloud, u_skyStretch, u_skyDrift [x,y]',
          '  the diagram: set u_foldThreshold, u_midribWidthPx, u_midribRimMax',
          '',
          'To re-solve the tone window: __rose.debug(1); __rose.measure()',
          'then set u_toneBlack / u_toneWhite to the reported P2 / P98.',
          'Channel 1 is the value the window actually compares (post crease/furl),',
          'NOT channel 8, which is lighting only and sits earlier in the chain.',
        ].join('\n'),
      );
    },
  };

  (window as unknown as { __rose: typeof api }).__rose = api;
  console.info('[rose] probe installed -- __rose.help()');
}
