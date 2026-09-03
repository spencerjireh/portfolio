/**
 * Lettered callouts for the diagram.
 *
 * The atlas keys its line drawings with letters set on the drawing itself and
 * explained in the caption. Three petals carry one each here: A, an outer
 * guard petal; B, the heart; C, the calyx. Their centroids are read off the
 * geometry once at load (petals are separate islands, so a per-vertex petal
 * id groups them exactly) and projected through the diagram camera every
 * frame, so the letters ride the bloom as it turns.
 *
 * Centroids are the OPEN pose: the furl morph and the breeze are applied in
 * the vertex shader only. The page hides the letters while the bloom is still
 * opening, so nobody sees a letter floating beside a bud.
 */

import * as THREE from 'three';
import { PLATE_BONE, PLATE_SAGE } from './rose-params';

export interface CalloutModel {
  letter: string;
  /** Centroid in the mesh's local (glTF, Y-up) space. */
  local: THREE.Vector3;
}

export interface CalloutPoint {
  letter: string;
  /** Fractions of the diagram figure, 0..1, top-left origin. */
  x: number;
  y: number;
  visible: boolean;
}

interface Island {
  count: number;
  sum: THREE.Vector3;
}

export function computeCalloutModel(
  geometry: THREE.BufferGeometry,
  plates: number[],
  heart: boolean[],
): CalloutModel[] {
  const position = geometry.getAttribute('position');
  const rose = geometry.getAttribute('aRose');
  if (!position || !rose) return [];

  const islands = new Map<number, Island>();
  for (let i = 0; i < position.count; i++) {
    // getX denormalizes the byte attribute, so this is the vertex shader's own
    // floor(aRose.x * 255 + 0.5) decode.
    const petal = Math.round(rose.getX(i) * 255);
    let island = islands.get(petal);
    if (!island) {
      island = { count: 0, sum: new THREE.Vector3() };
      islands.set(petal, island);
    }
    island.count++;
    island.sum.x += position.getX(i);
    island.sum.y += position.getY(i);
    island.sum.z += position.getZ(i);
  }

  const centroid = (island: Island): THREE.Vector3 => island.sum.clone().divideScalar(island.count);

  let guard: { petal: number; reach: number } | null = null;
  let core: { petal: number; count: number } | null = null;
  let calyx: { petal: number; y: number; plate: number } | null = null;
  for (const [petal, island] of islands) {
    const c = centroid(island);
    const plate = plates[petal];
    if (plate === PLATE_BONE) {
      const reach = Math.hypot(c.x, c.z);
      if (!guard || reach > guard.reach) guard = { petal, reach };
    }
    if (heart[petal]) {
      if (!core || island.count > core.count) core = { petal, count: island.count };
    }
    // The calyx is the sage plate when the bake carries one; otherwise the
    // lowest island on the axis, which is the receptacle's own.
    if (plate === PLATE_SAGE || !calyx || calyx.plate !== PLATE_SAGE) {
      if (!calyx || c.y < calyx.y || (plate === PLATE_SAGE && calyx.plate !== PLATE_SAGE)) {
        calyx = { petal, y: c.y, plate };
      }
    }
  }
  // No wound heart in the bake: the innermost island stands in for it.
  if (!core) {
    let best: { petal: number; reach: number } | null = null;
    for (const [petal, island] of islands) {
      const c = centroid(island);
      const reach = Math.hypot(c.x, c.z);
      if (!best || reach < best.reach) best = { petal, reach };
    }
    if (best) core = { petal: best.petal, count: 0 };
  }

  const model: CalloutModel[] = [];
  const push = (letter: string, petal: number | undefined): void => {
    if (petal === undefined) return;
    const island = islands.get(petal);
    if (island) model.push({ letter, local: centroid(island) });
  };
  push('A', guard?.petal);
  push('B', core?.petal);
  push('C', calyx?.petal);
  return model;
}

const scratch = new THREE.Vector3();
const centre = new THREE.Vector3();

/**
 * How far a letter stands off its petal, as a fraction of the figure's height.
 * The atlas sets its letters beside the feature, not on it; a letter on the
 * drawing is lost in the lines.
 */
const STANDOFF = 0.16;

/**
 * Project the callouts into the diagram figure. `mesh.matrixWorld` carries
 * the mesh's own Y-up to Z-up rotation, the spin and the pose, so the local
 * centroids are never pre-rotated. Valid after a render, when the camera's
 * matrices are current.
 */
export function projectCallouts(
  model: CalloutModel[],
  mesh: THREE.Object3D,
  camera: THREE.Camera,
  out: CalloutPoint[],
): CalloutPoint[] {
  out.length = model.length;
  // The bloom's own centre on the figure, so each letter can be pushed
  // outward from it and sit just clear of the drawing.
  const aspect = camera instanceof THREE.PerspectiveCamera ? camera.aspect : 1;
  centre.set(0, 0, 0).applyMatrix4(mesh.matrixWorld).project(camera);
  const cx = (centre.x + 1) / 2;
  const cy = (1 - centre.y) / 2;
  for (let i = 0; i < model.length; i++) {
    const v = scratch.copy(model[i].local).applyMatrix4(mesh.matrixWorld).project(camera);
    const inFrustum = Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && v.z < 1;
    let x = (v.x + 1) / 2;
    let y = (1 - v.y) / 2;
    // Outward in figure space, aspect-corrected so the standoff is the same
    // distance on both axes.
    let dx = (x - cx) * aspect;
    let dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    x += (dx * STANDOFF) / aspect;
    y += dy * STANDOFF;
    const prev = out[i];
    const point = prev ?? { letter: model[i].letter, x: 0, y: 0, visible: false };
    point.letter = model[i].letter;
    point.x = x;
    point.y = y;
    point.visible = inFrustum && x > 0.02 && x < 0.98 && y > 0.03 && y < 0.97;
    out[i] = point;
  }
  return out;
}
