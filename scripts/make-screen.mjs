#!/usr/bin/env node
/**
 * make-screen.mjs -- the threshold screens the rose is printed through.
 *
 * The dither pass (js/webgl/shaders/dither.ts) quantizes tone by comparing
 * luma against a tiled threshold texture. This script is the single source of
 * truth for every such screen: it writes the runtime registry
 * (js/webgl/shaders/screens.generated.ts) and, on request, prints the CSS mask
 * tile the legend's type dissolves through, so the two artifacts can no longer
 * drift apart by hand.
 *
 *   node scripts/make-screen.mjs                 # regenerate the registry (SHIPPED screens only)
 *   node scripts/make-screen.mjs css <name>      # print the CSS tile: --dither-screen and --dither-tile
 *   node scripts/make-screen.mjs list            # names, level counts, which ones ship
 *
 * The CSS tile is an SVG data URI of 2px rects for an ordered screen, and for
 * a stochastic one an 8-bit greyscale PNG written to public/screen-<name>.png
 * (a base64 PNG in the stylesheet cost 8KB gzipped on the render-blocking
 * path; a file is fetched off it and cached). Either way the greys are the
 * same threshold bytes the shader samples, so the legend's type and the plate
 * dissolve through one screen.
 *
 * Orientation. Matrices below are written in TEXTURE order: the first row is
 * row 0 of the DataTexture, which sits at v = 0, the BOTTOM of the tile on
 * screen. The CSS emitter reverses the rows, because an SVG's y = 0 is its
 * top, so both artifacts show the same tile the same way up.
 *
 * Threshold byte for a cell of rank r in a screen of M levels is
 * round(((r + 0.5) / M) * 255), floored at 1 -- centred in its quantization
 * bucket, the same mapping the runtime has always used, and never 0, which
 * would print the bare void.
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

/** Dither cell size in CSS pixels. Must match DOT_SCALE in three-manager.ts. */
const DOT_SCALE = 2;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'js', 'webgl', 'shaders', 'screens.generated.ts');
/** Where a stochastic screen's CSS tile is written; served at /screen-<name>.png. */
const PUBLIC = join(ROOT, 'public');

// ---------------------------------------------------------------------------
// Ordered screens
// ---------------------------------------------------------------------------

/** The recursive Bayer 8x8. Dots appear one at a time, spread as evenly as a grid allows. */
const BAYER8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

/** Clustered dot, 4x4: one dot per tile, growing from the centre. */
const CLUSTER4 = [
  [12, 5, 6, 13],
  [4, 0, 1, 7],
  [11, 3, 2, 8],
  [15, 10, 9, 14],
];

/**
 * Clustered dot, 8x8: two dot centres per tile on the diagonal, one growing
 * and one closing, which is the classic 45-degree halftone screen.
 */
const CLUSTER8 = [
  [24, 10, 12, 26, 35, 47, 49, 37],
  [8, 0, 2, 14, 45, 59, 61, 51],
  [22, 6, 4, 16, 43, 57, 63, 53],
  [30, 20, 18, 28, 33, 41, 55, 39],
  [34, 46, 48, 36, 25, 11, 13, 27],
  [44, 58, 60, 50, 9, 1, 3, 15],
  [42, 56, 62, 52, 23, 7, 5, 17],
  [32, 40, 54, 38, 31, 21, 19, 29],
];

/**
 * Line screen, 8x8: tone becomes line weight. Rows fill from the tile's
 * centre outward (eight thicknesses), and a 1x8 Bayer ramp along the row
 * fills the levels between one thickness and the next. `diagonal` keys the
 * thickness on (x + y) instead of y, for 45-degree hatching.
 */
function lineScreen(diagonal) {
  const order = [3, 4, 2, 5, 1, 6, 0, 7];
  const level = new Array(8);
  order.forEach((r, i) => {
    level[r] = i;
  });
  const ramp = [0, 4, 2, 6, 1, 5, 3, 7];
  const m = [];
  for (let y = 0; y < 8; y++) {
    const row = [];
    for (let x = 0; x < 8; x++) {
      const key = diagonal ? (x + y) % 8 : y;
      row.push(level[key] * 8 + ramp[x]);
    }
    m.push(row);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Blue noise (void-and-cluster, Ulichney 1993), wrapped so the tile is seamless
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returns ranks 0..n*n-1, row-major. */
function blueNoise(n, sigma, radius, seed) {
  const M = n * n;
  const rand = mulberry32(seed);

  const kernel = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      kernel.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))]);
    }
  }
  const splat = (energy, i, sign) => {
    const x = i % n;
    const y = (i - x) / n;
    for (const [dx, dy, w] of kernel) {
      const xx = (x + dx + n) % n;
      const yy = (y + dy + n) % n;
      energy[yy * n + xx] += sign * w;
    }
  };
  const argBest = (bp, energy, want, pickMax) => {
    let best = -1;
    let bestE = pickMax ? -Infinity : Infinity;
    for (let i = 0; i < M; i++) {
      if (bp[i] !== want) continue;
      const e = energy[i];
      if (pickMax ? e > bestE : e < bestE) {
        bestE = e;
        best = i;
      }
    }
    return best;
  };

  // Prototype: a sparse random pattern, relaxed until the tightest cluster
  // and the largest void are the same cell.
  const bp = new Uint8Array(M);
  const energy = new Float64Array(M);
  let ones = 0;
  const target = Math.floor(M * 0.1);
  while (ones < target) {
    const i = Math.floor(rand() * M);
    if (bp[i]) continue;
    bp[i] = 1;
    splat(energy, i, 1);
    ones++;
  }
  for (let guard = 0; guard < 10 * M; guard++) {
    const c = argBest(bp, energy, 1, true);
    bp[c] = 0;
    splat(energy, c, -1);
    const v = argBest(bp, energy, 0, false);
    bp[v] = 1;
    splat(energy, v, 1);
    if (v === c) break;
  }

  const rank = new Int32Array(M).fill(-1);

  // Phase 1: peel the prototype apart, tightest cluster first, ranks counting down.
  const bp1 = bp.slice();
  const e1 = energy.slice();
  let count = ones;
  while (count > 0) {
    const c = argBest(bp1, e1, 1, true);
    bp1[c] = 0;
    splat(e1, c, -1);
    count--;
    rank[c] = count;
  }

  // Phases 2 and 3: fill the prototype's largest void, ranks counting up.
  // Past half full the "largest void" of the ones is the tightest cluster of
  // the zeros, so one loop covers both of Ulichney's phases.
  count = ones;
  while (count < M) {
    const v = argBest(bp, energy, 0, false);
    bp[v] = 1;
    splat(energy, v, 1);
    rank[v] = count;
    count++;
  }
  return Array.from(rank);
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

function flatten(matrix) {
  return matrix.flat();
}

function assertPermutation(name, ranks) {
  const seen = new Set(ranks);
  if (seen.size !== ranks.length || Math.min(...ranks) !== 0 || Math.max(...ranks) !== ranks.length - 1) {
    throw new Error(`${name}: ranks are not a permutation of 0..${ranks.length - 1}`);
  }
}

function thresholds(ranks) {
  const M = ranks.length;
  // Floor of 1: a threshold byte of 0 would let a bare void cell (luma 0) pass
  // `step(threshold, luma)` and print in the first plate ink. Only screens
  // with more than 255 levels ever round that low.
  return ranks.map((r) => Math.max(1, Math.round(((r + 0.5) / M) * 255)));
}

const SCREENS = [
  { name: 'bayer8', size: 8, ranks: flatten(BAYER8), note: 'recursive Bayer; the baseline' },
  { name: 'cluster4', size: 4, ranks: flatten(CLUSTER4), note: 'clustered dot, one centre per 4x4' },
  { name: 'cluster8', size: 8, ranks: flatten(CLUSTER8), note: 'clustered dot, 45-degree halftone' },
  { name: 'line8', size: 8, ranks: flatten(lineScreen(false)), note: 'horizontal line screen' },
  { name: 'line8d', size: 8, ranks: flatten(lineScreen(true)), note: '45-degree line screen' },
  { name: 'noise64', size: 64, ranks: blueNoise(64, 1.9, 6, 0x5eed), note: 'blue-noise stipple, seamless' },
];

for (const s of SCREENS) assertPermutation(s.name, s.ranks);

/**
 * What the registry ships. The rest stay defined here so any candidate of the
 * screen study can be regrown with one edit to this list.
 */
const SHIPPED = ['bayer8', 'cluster4', 'cluster8', 'noise64'];

function emitRegistry() {
  const shipped = SCREENS.filter((s) => SHIPPED.includes(s.name));
  const names = shipped.map((s) => `'${s.name}'`).join(' | ');
  const entries = shipped.map((s) => {
    const bytes = thresholds(s.ranks);
    const data =
      s.size <= 8
        ? `Uint8Array.from([${bytes.join(', ')}])`
        : `b64('${Buffer.from(Uint8Array.from(bytes)).toString('base64')}')`;
    return `  // ${s.note}\n  ${s.name}: { size: ${s.size}, data: ${data} },`;
  });
  return `/* Generated by scripts/make-screen.mjs -- do not edit; regenerate. */

export type ScreenName = ${names};

export interface Screen {
  /** Cells per side of the tile. */
  size: number;
  /** Threshold bytes, row-major; row 0 is the BOTTOM of the tile on screen. */
  data: Uint8Array;
}

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const SCREENS: Record<ScreenName, Screen> = {
${entries.join('\n')}
};
`;
}

// ---------------------------------------------------------------------------
// CSS tile
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** 8-bit greyscale PNG of a square tile; `rows` is top row first. */
function greyPng(size, rows) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(size * (size + 1));
  rows.forEach((row, y) => {
    raw[y * (size + 1)] = 0; // filter: none
    Buffer.from(row).copy(raw, y * (size + 1) + 1);
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function emitCss(name) {
  const s = SCREENS.find((x) => x.name === name);
  if (!s) throw new Error(`no screen named ${name}`);
  const bytes = thresholds(s.ranks);
  const tile = s.size * DOT_SCALE;
  // Rows top first: SVG y = 0 and PNG row 0 are the top; texture row 0 is the bottom.
  const rowsTopFirst = [];
  for (let y = 0; y < s.size; y++) {
    const row = s.size - 1 - y;
    rowsTopFirst.push(bytes.slice(row * s.size, (row + 1) * s.size));
  }
  const tail = `\n--dither-tile: ${tile}px;`;
  if (s.size > 8) {
    // A stochastic screen has no stepped SVG form; a greyscale PNG carries the
    // same bytes. Authored at its FINAL size, each cell DOT_SCALE px square:
    // a mask image is scaled with bilinear filtering, so a cell-resolution
    // tile stretched by mask-size would smear the thresholds into gradients.
    const up = rowsTopFirst.flatMap((row) => {
      const wide = row.flatMap((v) => Array(DOT_SCALE).fill(v));
      return Array(DOT_SCALE).fill(wide);
    });
    const file = `screen-${s.name}.png`;
    writeFileSync(join(PUBLIC, file), greyPng(tile, up));
    return `--dither-screen: url("/${file}");${tail}\n/* wrote public/${file} */`;
  }
  const rects = [];
  for (let y = 0; y < s.size; y++) {
    for (let x = 0; x < s.size; x++) {
      const hex = rowsTopFirst[y][x].toString(16).padStart(2, '0');
      rects.push(
        `%3Crect x='${x * DOT_SCALE}' y='${y * DOT_SCALE}' width='${DOT_SCALE}' height='${DOT_SCALE}' fill='%23${hex}${hex}${hex}'/%3E`,
      );
    }
  }
  const svg = `%3Csvg xmlns='http://www.w3.org/2000/svg' width='${tile}' height='${tile}' shape-rendering='crispEdges'%3E${rects.join('')}%3C/svg%3E`;
  return `--dither-screen: url("data:image/svg+xml,${svg}");${tail}`;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'css') {
  process.stdout.write(`${emitCss(arg)}\n`);
} else if (cmd === 'list') {
  for (const s of SCREENS) {
    const ships = SHIPPED.includes(s.name) ? 'ships' : '     ';
    console.log(
      `${s.name.padEnd(9)} ${String(s.size).padStart(2)}x${s.size}  ${String(s.ranks.length).padStart(4)} levels  ${ships}  ${s.note}`,
    );
  }
} else {
  writeFileSync(OUT, emitRegistry());
  console.log(`wrote ${OUT}`);
}
