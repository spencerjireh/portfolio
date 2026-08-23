/**
 * Rose mesh loader.
 *
 * Fetches the baked bloom (assets/rose.glb) and hands back everything the print
 * pipeline needs: the geometry, a per-petal plate lookup texture, and the baked
 * extents the fit solve reads instead of measuring.
 *
 * The asset is produced by `npm run bake` from rose.blend; the contract between
 * the two lives in docs/rose-spec.md and scripts/lib/rose-glb.mjs. Everything
 * here that throws is guarding a SILENT failure -- a missing attribute or a
 * requantized channel doesn't crash, it just prints the wrong picture.
 */

import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
// Imported (not served from public/) so Vite content-hashes the filenames, which
// is what makes the immutable cache header in nginx.conf safe.
import branchUrl from '../../assets/branch.glb?url';
import roseUrl from '../../assets/rose.glb?url';

/** Caption content, authored in Blender and carried through the bake. */
export interface RoseSpec {
  /** Monograph plate reference, e.g. 'PL. I' */
  plate: string;
  /** Species line shown above the plate mark */
  caption: string;
}

export interface RoseAsset {
  geometry: THREE.BufferGeometry;
  /** 256x1 RGBA8, R = plate index. Indexed by petal, read in the fragment stage. */
  plateLUT: THREE.DataTexture;
  /** Silhouette reach in the XZ plane, post-normalization. Fallback for the fit solve. */
  radialExtent: number;
  /** Reach along the bloom axis. Fallback for the fit solve. */
  axialExtent: number;
  /**
   * The bloom's silhouette as a convex polygon in the (radius, axis) half-plane,
   * covering BOTH poses. This is what the fit solve actually bounds against --
   * radialExtent x axialExtent is a cylinder whose corner no vertex occupies.
   */
  profile: number[][];
  spec: RoseSpec;
}

export class RoseAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoseAssetError';
  }
}

/** Plate index used for any petal the bake didn't name. Bone is the majority ink. */
const PLATE_BONE = 4;
/** The calyx plate. Islands wearing it are excluded from the wedge. */
const PLATE_SAGE = 2;
const LUT_WIDTH = 256;

/** GLSL fract(), so the LUT's per-petal hash matches the one in the shaders. */
const fract = (x: number) => x - Math.floor(x);

/**
 * Oldest asset this build can read. Bumped to 3 when the plate indices were
 * renumbered to make room for crimson: in a version 2 asset plate 3 means BONE,
 * and bone is ~two thirds of the bloom, so loading one would silently print most
 * of the flower in the accent ink. Unlike the 1 -> 2 occlusion bump there is no
 * graceful degradation available, so this refuses rather than guesses.
 */
const MIN_EXTRAS_VERSION = 3;

interface RoseExtras {
  version: number;
  islands: number;
  plates: number[];
  /** Additive since version 3: true for the wound heart's spiral segments.
   *  Absent on older assets, which degrades to "no heart islands". */
  heart?: boolean[];
  radialExtent: number;
  axialExtent: number;
  /** Absent before version 3; the fit solve falls back to the cylinder bound. */
  profile?: number[][];
  vertices: number;
  triangles: number;
  plate: string;
  caption: string;
}

/**
 * Per-petal plate table as a texture rather than a uniform array.
 *
 * A uniform array would be the obvious encoding, but the petal index is derived
 * from a vertex attribute, and indexing a uniform array with a non-constant is
 * the kind of thing that works on the machine you test it on. A Nearest-filtered
 * lookup is unconditional. It also means a plate can be reassigned at runtime
 * (see rose-probe) without a Blender round trip.
 */
// The wedge on a heart segment, as a fraction of full strength. A full-strength
// wedge on the spiral's long arc segments prints as disconnected crimson
// patches that fragment the eye; at ~40% the crimson instead traces the wound
// crescent, which is where a real bicolour bloom is most saturated. Measured
// against both extremes on 2026-08-04 -- 0 leaves the eye a blank knot.
const HEART_WEDGE = 0.4;

function buildPlateLUT(plates: number[], heart: boolean[] = []): THREE.DataTexture {
  const data = new Uint8Array(LUT_WIDTH * 4);
  for (let i = 0; i < LUT_WIDTH; i++) {
    const plate = plates[i] ?? PLATE_BONE;
    data[i * 4] = plate;
    // G: wedge strength. Off for the calyx, which keeps its flat sage -- sepals
    // and the receptacle are not petals and have no business blushing. Gating on
    // "not sage" rather than "is a warm plate" matters: bone is most of the
    // bloom's area, so gating to the warm minority would hide the wedge.
    // Softened on the wound heart's spiral segments, see HEART_WEDGE.
    const gate = plate === PLATE_SAGE ? 0 : heart[i] ? HEART_WEDGE : 1;
    data[i * 4 + 1] = Math.round(gate * 255);
    // B: per-petal turn offset, so petals blush to visibly different heights.
    // A deterministic hash of the petal index -- the same bloom on every load,
    // and no extra bake data. Real bicolour roses vary this petal to petal; a
    // single shared turn height would draw a colour contour ring across the bloom.
    data[i * 4 + 2] = Math.floor(fract(Math.sin(i * 12.9898) * 43758.5453) * 255);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, LUT_WIDTH, 1, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  // Raw index data, not colour -- any transfer function would corrupt the decode.
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** The baked bloom. */
export function loadRoseAsset(): Promise<RoseAsset> {
  return loadBakedAsset(roseUrl, 'rose.glb');
}

/** The baked branch. Same bake, same contract (its Furled key is identity). */
export function loadBranchAsset(): Promise<RoseAsset> {
  return loadBakedAsset(branchUrl, 'branch.glb');
}

async function loadBakedAsset(url: string, name: string): Promise<RoseAsset> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const gltf = await loader.loadAsync(url);

  let mesh: THREE.Mesh | null = null;
  gltf.scene.traverse((object) => {
    if (!mesh && (object as THREE.Mesh).isMesh) mesh = object as THREE.Mesh;
  });
  if (!mesh) throw new RoseAssetError(`${name} contains no mesh`);

  // Narrowing through traverse's callback loses the type; it is a Mesh by the guard above.
  const roseMesh = mesh as THREE.Mesh;
  const geometry = roseMesh.geometry;

  // The bake writes an identity node transform (positions are hand-quantized, so
  // no compensating scale is introduced). Anything else means the asset was
  // produced by a different pipeline and the geometry would render at the wrong size.
  if (!roseMesh.matrix.equals(new THREE.Matrix4())) {
    throw new RoseAssetError(`${name} node carries a transform; the bake must emit identity`);
  }

  // Drop the material GLTFLoader synthesised -- the print supplies its own.
  const material = roseMesh.material;
  if (Array.isArray(material)) {
    for (const m of material) m.dispose();
  } else {
    material.dispose();
  }

  const raw = geometry.getAttribute('_rose');
  if (!raw) {
    throw new RoseAssetError(`${name} is missing the _ROSE attribute -- the bake regressed. See docs/rose-spec.md.`);
  }
  // Rename off the underscore so the shader can declare a plain `aRose`.
  // A leading underscore is legal GLSL, but there is no reason to find out
  // which driver disagrees.
  geometry.setAttribute('aRose', raw);
  geometry.deleteAttribute('_rose');

  const raw2 = geometry.getAttribute('_rose2');
  if (!raw2) {
    throw new RoseAssetError(`${name} is missing the _ROSE2 attribute -- the bake regressed. See docs/rose-spec.md.`);
  }
  geometry.setAttribute('aRose2', raw2);
  geometry.deleteAttribute('_rose2');

  if (!geometry.morphAttributes.position?.length) {
    throw new RoseAssetError(`${name} has no morph target; the bloom reveal has nothing to animate`);
  }

  const extras = (gltf.userData?.rose ?? gltf.scene.userData?.rose) as RoseExtras | undefined;
  if (!extras) {
    throw new RoseAssetError(`${name} carries no extras.rose; the plate table and extents are missing`);
  }
  if (!(extras.version >= MIN_EXTRAS_VERSION)) {
    throw new RoseAssetError(
      `${name} is version ${extras.version}, but this build needs ${MIN_EXTRAS_VERSION}. ` +
        'Its plate indices predate the crimson plate, so bone petals would print crimson. Run `npm run bake`.',
    );
  }

  if (import.meta.env.DEV) {
    const petals = raw.count > 0 ? extras.islands : 0;
    if (extras.plates.length !== petals) {
      console.warn(`[rose] plates[] has ${extras.plates.length} entries for ${petals} islands`);
    }
    console.info(
      `[rose] ${extras.triangles.toLocaleString()} tris, ${extras.islands} petals, ` +
        `radial ${extras.radialExtent.toFixed(3)} axial ${extras.axialExtent.toFixed(3)}`,
    );
  }

  // Falling back to the four corners of the cylinder reproduces the pre-profile
  // fit exactly, so an asset without one frames as it always did rather than
  // collapsing to nothing.
  const profile = extras.profile?.length
    ? extras.profile
    : [
        [extras.radialExtent, extras.axialExtent],
        [extras.radialExtent, -extras.axialExtent],
        [0, extras.axialExtent],
        [0, -extras.axialExtent],
      ];

  return {
    geometry,
    plateLUT: buildPlateLUT(extras.plates, extras.heart ?? []),
    radialExtent: extras.radialExtent,
    axialExtent: extras.axialExtent,
    profile,
    spec: { plate: extras.plate, caption: extras.caption },
  };
}
