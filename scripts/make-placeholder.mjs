/**
 * Placeholder rose generator -- THROWAWAY.
 *
 * Emits an assets/rose.glb that satisfies the real data contract exactly, so the
 * loader, shaders, reveal and print retune can all be built and tuned before a
 * single petal is sculpted. Delete this file once rose.blend exists.
 *
 * It ports Paul Nylander's parametric rose (the surface that used to be
 * evaluated live in the vertex shader) with one critical difference: each petal
 * is emitted as a SEPARATE ISLAND with its own vertices, never a continuous
 * strip. Island topology is the property the whole pipeline hinges on -- ink is
 * chosen per petal, and a petal is a connected component. A placeholder that
 * shared vertices between petals would validate nothing.
 *
 * Reference: https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/
 *
 *   node scripts/make-placeholder.mjs
 */

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printReport, writeRoseGlb } from './lib/rose-glb.mjs';

const PI = Math.PI;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'assets/rose.glb');

// Nylander's figures, matching the shape the shader used to draw.
const THETA_MIN = PI;
const THETA_MAX = 15 * PI;
const DENSITY = 3.6; // petal scallops per 2*PI of theta
const DECAY_OPEN = 8.0; // C in phi = (pi/2) * e^(-theta / (C*pi)); larger = flatter
const DECAY_FURLED = 3.2; // smaller = the bloom winds shut
const CURL_OPEN = 0.3;
const CURL_FURLED = 0.05;
const CURL_START = 0.5;
const TAPER_START = 0.88;
const CUP = 0.07;
const Z_CENTER = 0.2;

// Grid per petal. 28 x 24 quads is ~1.3k triangles per petal, which lands the
// whole bloom near the 40k budget in docs/rose-spec.md -- a realistic size
// stress, not a toy.
const THETA_SEGS = 28;
const X_SEGS = 24;

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Nylander's surface at (theta, aX), in the parametric frame where the bloom
 * axis is +Z. `open` in [0,1] blends the furled pose to the open one.
 */
function surface(theta, aX, aT, open) {
  const decay = DECAY_FURLED + (DECAY_OPEN - DECAY_FURLED) * open;
  const curl = CURL_FURLED + (CURL_OPEN - CURL_FURLED) * open;

  // Taper the cross-section to nothing at the outer end, so the strip's free
  // boundary becomes a furling tip instead of a rectangular tab.
  const x = aX * smoothstep(1.0, TAPER_START, aT);

  const phi0 = (PI / 2) * Math.exp(-theta / (decay * PI));
  const freedom = smoothstep(0.25, 0.65, aT);

  const m = ((DENSITY * theta) % (2 * PI)) / PI;
  const q = 1.25 * (1 - m) * (1 - m) - 0.25;
  const X = 1 - 0.5 * q * q;

  const b = 1.27689 * x - 1;
  let y = 1.95653 * x * x * b * b * Math.sin(phi0);

  // Cupping: bow the petal across its width so the face holds light.
  const scallop = Math.min(m, 2 - m);
  y += CUP * open * freedom * (scallop * (2 - scallop)) * x * x;

  // Reflex: let the opening angle keep growing along the petal's own length so
  // the tip rolls back under -- the strongest single cue that this is a flower.
  const phi = phi0 + curl * freedom * smoothstep(CURL_START, 1.0, aX);

  const r = X * (x * Math.sin(phi) + y * Math.cos(phi));
  const z = X * (x * Math.cos(phi) - y * Math.sin(phi)) - Z_CENTER;

  // Parametric frame -> glTF Y-up: (x, y, z) -> (x, z, -y). Determinant +1, so
  // handedness (and therefore winding) is preserved.
  return [r * Math.sin(theta), z, -(r * Math.cos(theta))];
}

function build() {
  const kMin = Math.ceil((DENSITY * THETA_MIN) / (2 * PI));
  const kMax = Math.floor((DENSITY * THETA_MAX) / (2 * PI));
  const petalCount = kMax - kMin;

  const vertsPerPetal = (THETA_SEGS + 1) * (X_SEGS + 1);
  const trisPerPetal = THETA_SEGS * X_SEGS * 2;
  const nv = vertsPerPetal * petalCount;
  const nt = trisPerPetal * petalCount;

  const positions = new Float32Array(nv * 3);
  const deltas = new Float32Array(nv * 3);
  const rose = new Uint8Array(nv * 4);
  const indices = new Uint32Array(nt * 3);

  let vp = 0;
  let ip = 0;

  // k counts down from the furled centre outward, so petal index 0 is the eye.
  for (let idx = 0; idx < petalCount; idx++) {
    const k = kMax - 1 - idx;
    const thetaLo = (2 * PI * k) / DENSITY;
    const thetaHi = (2 * PI * (k + 1)) / DENSITY;
    const base = vp / 3;

    for (let i = 0; i <= THETA_SEGS; i++) {
      const u = i / THETA_SEGS;
      const theta = thetaLo + (thetaHi - thetaLo) * u;
      // aT is the normalized position along the whole spiral, 0 at the furled
      // centre (thetaMax) and 1 at the outer rim -- the freedom/taper ramps key
      // off it, so it must be global, not per-petal.
      const aT = (THETA_MAX - theta) / (THETA_MAX - THETA_MIN);

      for (let j = 0; j <= X_SEGS; j++) {
        const v = j / X_SEGS;
        const open = surface(theta, v, aT, 1);
        const furled = surface(theta, v, aT, 0);

        positions[vp] = open[0];
        positions[vp + 1] = open[1];
        positions[vp + 2] = open[2];
        deltas[vp] = furled[0] - open[0];
        deltas[vp + 1] = furled[1] - open[1];
        deltas[vp + 2] = furled[2] - open[2];

        const o = (vp / 3) * 4;
        rose[o] = idx; // petal index, constant across the island
        rose[o + 1] = Math.round(v * 255); // rim distance: 0 at the base, 1 at the free margin
        // Boundary distance: the island is a (u,v) rectangle, so distance to
        // its open edge is the nearest of the four sides, doubled to reach 1
        // at the centre line.
        rose[o + 2] = Math.round(Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v)) * 2 * 255);
        rose[o + 3] = 0;

        vp += 3;
      }
    }

    for (let i = 0; i < THETA_SEGS; i++) {
      for (let j = 0; j < X_SEGS; j++) {
        const a = base + i * (X_SEGS + 1) + j;
        const b = base + (i + 1) * (X_SEGS + 1) + j;
        indices[ip++] = a;
        indices[ip++] = b;
        indices[ip++] = a + 1;
        indices[ip++] = b;
        indices[ip++] = b + 1;
        indices[ip++] = a + 1;
      }
    }
  }

  // Plates, hand-assigned -- the same by-hand composition the real bake reads
  // off Blender material slots. 0 rose, 1 madder, 2 sage, 3 bone.
  // Madder at the heart, a rose ring outside it, bone for the majority, and a
  // few outermost islands as stand-in sepals so the fourth ink is exercised.
  const plates = [];
  for (let i = 0; i < petalCount; i++) {
    if (i < 3) plates.push(1);
    else if (i < 8) plates.push(0);
    else if (i >= petalCount - 4) plates.push(2);
    else plates.push(3);
  }

  return {
    positions,
    deltas,
    rose,
    indices,
    meta: {
      plates,
      islands: petalCount,
      plate: 'PL. I',
      caption: 'Rosa × odorata',
      source: 'placeholder: Nylander parametric surface, one island per petal',
    },
  };
}

const data = build();
mkdirSync(dirname(OUT), { recursive: true });
const report = await writeRoseGlb({ ...data, outPath: OUT });
printReport(report, 'placeholder rose -> assets/rose.glb');
