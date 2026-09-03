/**
 * The sky the plate is printed on.
 *
 * Four channels of tileable value noise at lattice periods 64/32/16/8 texels,
 * baked smooth (smoothstep bilinear) so the composite pass sums two or three
 * already-soft fields instead of filtering white noise -- raw noise under a
 * bilinear sampler looks like stars, not cloud. Deterministic, so the plate is
 * the same plate on every load. Sampled with Linear + Repeat; the composite
 * stretches it horizontally so the tone reads as cirrus rather than blobs.
 */

import * as THREE from 'three';

const SIZE = 256;
const PERIODS = [64, 32, 16, 8] as const;

/** Integer hash to [0, 1). The channel is folded in so the four lattices are independent. */
function hash(x: number, y: number, c: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(c + 1, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

export function createSkyTexture(): THREE.DataTexture {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let c = 0; c < 4; c++) {
    const period = PERIODS[c];
    const cells = SIZE / period;
    for (let y = 0; y < SIZE; y++) {
      const gy = y / period;
      const y0 = Math.floor(gy);
      const fy = smooth(gy - y0);
      const ya = y0 % cells;
      const yb = (y0 + 1) % cells;
      for (let x = 0; x < SIZE; x++) {
        const gx = x / period;
        const x0 = Math.floor(gx);
        const fx = smooth(gx - x0);
        const xa = x0 % cells;
        const xb = (x0 + 1) % cells;
        const top = hash(xa, ya, c) * (1 - fx) + hash(xb, ya, c) * fx;
        const bottom = hash(xa, yb, c) * (1 - fx) + hash(xb, yb, c) * fx;
        const v = top * (1 - fy) + bottom * fy;
        data[(y * SIZE + x) * 4 + c] = Math.round(v * 255);
      }
    }
  }
  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
