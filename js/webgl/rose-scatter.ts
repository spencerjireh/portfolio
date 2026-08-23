/**
 * Fallen petals for the table.
 *
 * The bloom's own geometry is the only petal library there is, so the litter
 * is extracted from it: petals are separate connected components identified by
 * the aRose.x byte (rose-spec rule 6), and island ids are ordered inside-out,
 * so the highest ids are the outer/guard petals -- the ones a rose actually
 * drops. Meshopt reordering means an island's vertices are NOT contiguous;
 * extraction walks the index buffer and groups triangles by that byte.
 *
 * Each subset is rebuilt compact, with two deliberate edits:
 *
 * - Positions are denormalized (snorm16 -> float) and recentred to the
 *   island's own bounding-box centre. The bloom's origin is its axis, which
 *   for an outer petal is half a bloom away -- rotations about it would swing
 *   the petal through space rather than turn it.
 * - aRose.w (occlusion) is zeroed. The bake's AO is the shadow the petal sat
 *   in INSIDE the bloom; a petal lying alone on the table has no throat to be
 *   shaded by, and carrying it prints a stain with no cause.
 *
 * aRose.y/z (rim, boundary) and aRose2 are per-island fields and stay valid
 * in isolation. The morph target is dropped: a fallen petal has no bud pose.
 */

import * as THREE from 'three';

/** Sage plate index in the canonical order (see rose-params.ts). Sepals are
 *  sage, and a sepal on the table would read as a leaf pretending to be a
 *  petal -- skip them. */
const PLATE_SAGE = 2;

export function extractFallenPetals(
  geometry: THREE.BufferGeometry,
  plates: readonly number[],
  count = 3,
): THREE.BufferGeometry[] {
  const index = geometry.getIndex();
  const aRose = geometry.getAttribute('aRose');
  const aRose2 = geometry.getAttribute('aRose2');
  const position = geometry.getAttribute('position');
  if (!index || !aRose || !aRose2 || !position) return [];

  const idx = index.array as Uint16Array | Uint32Array;
  const roseBytes = aRose.array as Uint8Array;
  const rose2Bytes = aRose2.array as Uint8Array;
  const posRaw = position.array as Int16Array;

  // Triangles by island. Every vertex of a petal carries the same byte, so
  // the first corner speaks for the triangle.
  const byPetal = new Map<number, number[]>();
  for (let t = 0; t < idx.length; t += 3) {
    const id = roseBytes[idx[t] * 4];
    let tris = byPetal.get(id);
    if (!tris) {
      tris = [];
      byPetal.set(id, tris);
    }
    tris.push(t);
  }

  // Outermost non-sage islands, highest id first.
  const candidates = [...byPetal.keys()]
    .sort((a, b) => b - a)
    .filter((id) => plates[id] !== PLATE_SAGE)
    .slice(0, count);

  const out: THREE.BufferGeometry[] = [];
  for (const id of candidates) {
    const tris = byPetal.get(id);
    if (!tris) continue;

    // Old -> compact vertex remap.
    const remap = new Map<number, number>();
    const newIndex: number[] = [];
    for (const t of tris) {
      for (let c = 0; c < 3; c++) {
        const v = idx[t + c];
        let nv = remap.get(v);
        if (nv === undefined) {
          nv = remap.size;
          remap.set(v, nv);
        }
        newIndex.push(nv);
      }
    }

    const n = remap.size;
    const pos = new Float32Array(n * 3);
    const rose = new Uint8Array(n * 4);
    const rose2 = new Uint8Array(n * 4);
    for (const [v, nv] of remap) {
      // snorm16 -> float, per the KHR_mesh_quantization decode.
      pos[nv * 3] = Math.max(posRaw[v * 3] / 32767, -1);
      pos[nv * 3 + 1] = Math.max(posRaw[v * 3 + 1] / 32767, -1);
      pos[nv * 3 + 2] = Math.max(posRaw[v * 3 + 2] / 32767, -1);
      rose.set(roseBytes.subarray(v * 4, v * 4 + 4), nv * 4);
      rose[nv * 4 + 3] = 0; // drop the bloom's baked AO
      rose2.set(rose2Bytes.subarray(v * 4, v * 4 + 4), nv * 4);
    }

    // Recentre to the island's own bbox centre.
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < n; v++) {
      for (let a = 0; a < 3; a++) {
        const c = pos[v * 3 + a];
        if (c < min[a]) min[a] = c;
        if (c > max[a]) max[a] = c;
      }
    }
    for (let v = 0; v < n; v++) {
      for (let a = 0; a < 3; a++) {
        pos[v * 3 + a] -= (min[a] + max[a]) / 2;
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aRose', new THREE.BufferAttribute(rose, 4, true));
    g.setAttribute('aRose2', new THREE.BufferAttribute(rose2, 4, true));
    g.setIndex(newIndex);
    out.push(g);
  }
  return out;
}
