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
// Imported (not served from public/) so Vite content-hashes the filename, which
// is what makes the immutable cache header in nginx.conf safe.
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
  /** Silhouette reach in the XZ plane, post-normalization. Feeds the fit solve. */
  radialExtent: number;
  /** Reach along the bloom axis. The three-quarter pose needs this for the fit. */
  axialExtent: number;
  spec: RoseSpec;
}

export class RoseAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoseAssetError';
  }
}

/** Plate index used for any petal the bake didn't name. Bone is the majority ink. */
const PLATE_BONE = 3;
const LUT_WIDTH = 256;

interface RoseExtras {
  version: number;
  islands: number;
  plates: number[];
  radialExtent: number;
  axialExtent: number;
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
function buildPlateLUT(plates: number[]): THREE.DataTexture {
  const data = new Uint8Array(LUT_WIDTH * 4);
  for (let i = 0; i < LUT_WIDTH; i++) {
    data[i * 4] = plates[i] ?? PLATE_BONE;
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

export async function loadRoseAsset(): Promise<RoseAsset> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const gltf = await loader.loadAsync(roseUrl);

  let mesh: THREE.Mesh | null = null;
  gltf.scene.traverse((object) => {
    if (!mesh && (object as THREE.Mesh).isMesh) mesh = object as THREE.Mesh;
  });
  if (!mesh) throw new RoseAssetError('rose.glb contains no mesh');

  // Narrowing through traverse's callback loses the type; it is a Mesh by the guard above.
  const roseMesh = mesh as THREE.Mesh;
  const geometry = roseMesh.geometry;

  // The bake writes an identity node transform (positions are hand-quantized, so
  // no compensating scale is introduced). Anything else means the asset was
  // produced by a different pipeline and the geometry would render at the wrong size.
  if (!roseMesh.matrix.equals(new THREE.Matrix4())) {
    throw new RoseAssetError('rose.glb node carries a transform; the bake must emit identity');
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
    throw new RoseAssetError('rose.glb is missing the _ROSE attribute -- the bake regressed. See docs/rose-spec.md.');
  }
  // Rename off the underscore so the shader can declare a plain `aRose`.
  // A leading underscore is legal GLSL, but there is no reason to find out
  // which driver disagrees.
  geometry.setAttribute('aRose', raw);
  geometry.deleteAttribute('_rose');

  if (!geometry.morphAttributes.position?.length) {
    throw new RoseAssetError('rose.glb has no morph target; the bloom reveal has nothing to animate');
  }

  const extras = (gltf.userData?.rose ?? gltf.scene.userData?.rose) as RoseExtras | undefined;
  if (!extras) {
    throw new RoseAssetError('rose.glb carries no extras.rose; the plate table and extents are missing');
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

  return {
    geometry,
    plateLUT: buildPlateLUT(extras.plates),
    radialExtent: extras.radialExtent,
    axialExtent: extras.axialExtent,
    spec: { plate: extras.plate, caption: extras.caption },
  };
}
