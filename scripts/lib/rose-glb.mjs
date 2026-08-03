/**
 * Rose glTF assembly.
 *
 * Shared tail for both `bake.mjs` (real Blender mesh) and `make-placeholder.mjs`
 * (procedural stand-in), so the compression path is identical and any surprise
 * shows up on whichever runs first.
 *
 * The data contract is documented in docs/rose-spec.md and js/webgl/rose-mesh.ts.
 * Both ends must agree; the round-trip verify below is what keeps them honest.
 */

import { gzipSync } from 'node:zlib';
import { Document, NodeIO, Primitive } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { reorder } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

/** Hard ceiling on the shipped asset. Above this the hero costs more than it earns. */
export const GZIP_BUDGET_BYTES = 300 * 1024;

export const PLATE_NAMES = ['rose', 'madder', 'sage', 'bone'];

/**
 * Normalize both poses by ONE factor, chosen so that every position component
 * AND every morph delta component lands inside [-1, 1].
 *
 * Why one factor for all of it: positions and morph deltas both ship as
 * normalized int16, whose representable range IS [-1, 1]. A delta between two
 * points of a unit-box mesh can reach 2, so scaling by the position extent
 * alone would clip the morph on any petal that travels far. Folding the delta
 * extent into the same divisor costs at most one bit of position precision --
 * and in practice zero, because petals never travel the full diameter.
 *
 * int16 over [-1,1] is a step of 3e-5 of the bloom radius. One dither dot is
 * about 5e-3 of it, so quantization sits ~160x below anything that can print.
 */
function solveScale(positions, deltas) {
  let maxAbs = 0;
  for (let i = 0; i < positions.length; i++) {
    const a = Math.abs(positions[i]);
    if (a > maxAbs) maxAbs = a;
  }
  let maxDelta = 0;
  for (let i = 0; i < deltas.length; i++) {
    const a = Math.abs(deltas[i]);
    if (a > maxDelta) maxDelta = a;
  }
  if (maxAbs === 0) throw new Error('degenerate mesh: all positions are at the origin');
  return 1 / Math.max(maxAbs, maxDelta);
}

/** Float -> normalized int16, saturating. */
function toSNorm16(src, scale) {
  const out = new Int16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = Math.round(src[i] * scale * 32767);
    out[i] = v > 32767 ? 32767 : v < -32767 ? -32767 : v;
  }
  return out;
}

function radialExtentOf(positions) {
  // glTF is Y-up: the bloom axis is +Y, so "radial" is the XZ plane.
  let max = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const r = Math.hypot(positions[i], positions[i + 2]);
    if (r > max) max = r;
  }
  return max;
}

function axialExtentOf(positions) {
  let max = 0;
  for (let i = 1; i < positions.length; i += 3) {
    const a = Math.abs(positions[i]);
    if (a > max) max = a;
  }
  return max;
}

/**
 * Assemble, compress, write and verify assets/rose.glb.
 *
 * @param positions Float32Array(nv*3) open pose, glTF Y-up, origin on the spin axis
 * @param deltas    Float32Array(nv*3) furled minus open
 * @param rose      Uint8Array(nv*4)   petal index / rim / boundary / spare
 * @param indices   Uint32Array(nt*3)  from the OPEN pose's triangulation
 * @param meta      { plates:number[], islands:number, plate:string, caption:string, source:string }
 */
export async function writeRoseGlb({ positions, deltas, rose, indices, meta, outPath }) {
  const nv = positions.length / 3;
  const nt = indices.length / 3;

  if (deltas.length !== positions.length) throw new Error('deltas/positions length mismatch');
  if (rose.length !== nv * 4) throw new Error(`_ROSE length mismatch: ${rose.length} != ${nv * 4}`);
  if (meta.plates.length !== meta.islands) {
    throw new Error(`plates[] has ${meta.plates.length} entries for ${meta.islands} islands`);
  }
  if (meta.islands > 256) throw new Error(`${meta.islands} islands exceeds the 256 the plate LUT can address`);

  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;

  const scale = solveScale(positions, deltas);
  const qPos = toSNorm16(positions, scale);
  const qDelta = toSNorm16(deltas, scale);

  // Extents are measured AFTER scaling, in the space the runtime actually sees,
  // and shipped in extras so the fit solve never re-measures 20k vertices on the
  // main thread. ROSE_EXTENT stops being a hand-measured constant.
  const scaled = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i++) scaled[i] = positions[i] * scale;
  const radialExtent = radialExtentOf(scaled);
  const axialExtent = axialExtentOf(scaled);

  const doc = new Document();
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  const buffer = doc.createBuffer();

  const posAcc = doc.createAccessor('POSITION').setArray(qPos).setType('VEC3').setNormalized(true).setBuffer(buffer);
  const roseAcc = doc.createAccessor('_ROSE').setArray(rose).setType('VEC4').setNormalized(true).setBuffer(buffer);
  const idxArray = nv < 65536 ? new Uint16Array(indices) : new Uint32Array(indices);
  const idxAcc = doc.createAccessor('indices').setArray(idxArray).setType('SCALAR').setBuffer(buffer);
  const deltaAcc = doc.createAccessor('FURLED').setArray(qDelta).setType('VEC3').setNormalized(true).setBuffer(buffer);

  const target = doc.createPrimitiveTarget('Furled').setAttribute('POSITION', deltaAcc);
  const prim = doc
    .createPrimitive()
    .setMode(Primitive.Mode.TRIANGLES)
    .setAttribute('POSITION', posAcc)
    .setAttribute('_ROSE', roseAcc)
    .setIndices(idxAcc)
    .addTarget(target);

  // three reads morph target names from mesh extras.targetNames (GLTFLoader.js:2425).
  const mesh = doc
    .createMesh('Rose')
    .addPrimitive(prim)
    .setExtras({ targetNames: ['Furled'] });
  const node = doc.createNode('Rose').setMesh(mesh);
  const scene = doc.createScene('Rose').addChild(node);
  doc.getRoot().setDefaultScene(scene);

  const extras = {
    rose: {
      version: 1,
      islands: meta.islands,
      plates: meta.plates,
      radialExtent,
      axialExtent,
      vertices: nv,
      triangles: nt,
      plate: meta.plate,
      caption: meta.caption,
      source: meta.source,
    },
  };
  // Written to both because GLTFLoader surfaces root extras on gltf.userData
  // (:2672) and scene extras on gltf.scene.userData (:4347); which one is
  // convenient depends on how the caller unwraps the result.
  doc.getRoot().setExtras(extras);
  scene.setExtras(extras);

  // reorder() only permutes vertices -- it remaps every attribute and every
  // morph target together, so the pairing survives. It runs BEFORE compression
  // because the meshopt vertex codec pays off on cache-coherent order, and
  // because _ROSE.x is island-constant it collapses into long single-byte runs.
  await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }));

  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });

  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

  await io.write(outPath, doc);

  const report = await verify({ outPath, io, nv, nt, rose, extras, scale, radialExtent, axialExtent });
  return report;
}

/**
 * Re-read what we just wrote and prove nothing was mangled.
 *
 * This exists because every failure mode in this pipeline is SILENT: a rescaled
 * _ROSE.x prints the wrong ink, a dropped attribute prints a flat blob, a
 * re-quantized rim distance moves the inked edge. None of them throw. They just
 * look slightly wrong, weeks later, with no obvious cause.
 */
async function verify({ outPath, io, nv, nt, rose, extras, scale, radialExtent, axialExtent }) {
  const rt = await io.read(outPath);
  const meshes = rt.getRoot().listMeshes();
  if (meshes.length !== 1) throw new Error(`verify: expected 1 mesh, found ${meshes.length}`);
  const prims = meshes[0].listPrimitives();
  if (prims.length !== 1) throw new Error(`verify: expected 1 primitive, found ${prims.length}`);
  const prim = prims[0];

  const rtPos = prim.getAttribute('POSITION');
  const rtRose = prim.getAttribute('_ROSE');
  if (!rtRose) throw new Error('verify: _ROSE attribute did not survive the write');
  if (rtPos.getCount() !== nv) throw new Error(`verify: ${rtPos.getCount()} vertices, expected ${nv}`);
  if (prim.getIndices().getCount() !== nt * 3) throw new Error('verify: triangle count changed');

  const targets = prim.listTargets();
  if (targets.length !== 1) throw new Error(`verify: expected 1 morph target, found ${targets.length}`);
  if (!targets[0].getAttribute('POSITION')) throw new Error('verify: morph target lost its POSITION');
  const names = meshes[0].getExtras()?.targetNames;
  if (!Array.isArray(names) || names[0] !== 'Furled') {
    throw new Error(`verify: extras.targetNames is ${JSON.stringify(names)}, expected ["Furled"]`);
  }

  if (!rt.getRoot().getExtras()?.rose) throw new Error('verify: root extras.rose missing');
  if (!rt.getRoot().listScenes()[0].getExtras()?.rose) throw new Error('verify: scene extras.rose missing');

  // _ROSE must be byte-identical. reorder() permutes, so compare as a multiset
  // of rows rather than element-wise.
  const rtRoseArr = rtRose.getArray();
  if (rtRoseArr.constructor !== Uint8Array) {
    throw new Error(
      `verify: _ROSE came back as ${rtRoseArr.constructor.name}, expected Uint8Array -- it was requantized`,
    );
  }
  if (!rtRose.getNormalized()) throw new Error('verify: _ROSE lost its normalized flag');
  const key = (a, i) => `${a[i]},${a[i + 1]},${a[i + 2]},${a[i + 3]}`;
  const before = new Map();
  for (let i = 0; i < rose.length; i += 4) {
    const k = key(rose, i);
    before.set(k, (before.get(k) ?? 0) + 1);
  }
  for (let i = 0; i < rtRoseArr.length; i += 4) {
    const k = key(rtRoseArr, i);
    const n = before.get(k);
    if (!n) throw new Error(`verify: _ROSE row [${k}] appeared after the round trip -- data was rewritten`);
    before.set(k, n - 1);
  }
  for (const [k, n] of before) {
    if (n !== 0) throw new Error(`verify: _ROSE row [${k}] lost ${n} instances in the round trip`);
  }

  // Per-plate vertex histogram, decoded the same way the shader will.
  const plates = extras.rose.plates;
  const hist = new Array(PLATE_NAMES.length).fill(0);
  for (let i = 0; i < rtRoseArr.length; i += 4) {
    const petal = rtRoseArr[i];
    const plate = plates[petal];
    if (plate === undefined) throw new Error(`verify: vertex references petal ${petal}, which has no plate`);
    hist[plate]++;
  }

  const bytes = (await import('node:fs')).readFileSync(outPath);
  const gzip = gzipSync(bytes).length;

  return {
    bytes: bytes.length,
    gzip,
    vertices: nv,
    triangles: nt,
    islands: extras.rose.islands,
    plateVertexHistogram: hist,
    radialExtent,
    axialExtent,
    modelScale: scale,
  };
}

/** Human-readable bake report. Throws if the asset busts the budget. */
export function printReport(report, label) {
  const pct = (n) => `${((n / report.vertices) * 100).toFixed(1)}%`;
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  console.log(`\n  ${label}`);
  console.log(`  ${'-'.repeat(label.length)}`);
  console.log(`  islands     ${report.islands}`);
  console.log(`  vertices    ${report.vertices.toLocaleString()}`);
  console.log(`  triangles   ${report.triangles.toLocaleString()}`);
  console.log(`  extent      radial ${report.radialExtent.toFixed(4)}  axial ${report.axialExtent.toFixed(4)}`);
  console.log(`  plates      ${PLATE_NAMES.map((n, i) => `${n} ${pct(report.plateVertexHistogram[i])}`).join('  ')}`);
  console.log(`  size        ${kb(report.bytes)} raw / ${kb(report.gzip)} gzipped`);

  if (report.gzip > GZIP_BUDGET_BYTES) {
    throw new Error(
      `budget exceeded: ${kb(report.gzip)} gzipped > ${kb(GZIP_BUDGET_BYTES)}. ` +
        `Reduce triangles, or see docs/rose-spec.md for the fallbacks.`,
    );
  }
  const headroom = ((1 - report.gzip / GZIP_BUDGET_BYTES) * 100).toFixed(0);
  console.log(`  budget      ok, ${headroom}% headroom\n`);
}
