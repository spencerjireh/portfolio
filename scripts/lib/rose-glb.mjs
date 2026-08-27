/**
 * Rose glTF assembly.
 *
 * Tail half of `bake.mjs`: takes the arrays Blender produced and packages them
 * as a compressed glTF.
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

/** Canonical order; see js/webgl/rose-params.ts and docs/rose-spec.md section 1. */
export const PLATE_NAMES = ['rose', 'madder', 'sage', 'crimson', 'bone'];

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

/** Counter-clockwise 2D convex hull, monotone chain. Returns [] for < 3 distinct points. */
function convexHull(points) {
  const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const uniq = [];
  for (const p of sorted) {
    const last = uniq[uniq.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) uniq.push(p);
  }
  if (uniq.length < 3) return uniq;

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (seq) => {
    const out = [];
    for (const p of seq) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return half(uniq).concat(half(uniq.slice().reverse()));
}

/**
 * The bloom's silhouette in the (radius, axis) half-plane, as a convex polygon.
 *
 * This exists because bounding the bloom by radialExtent x axialExtent is a
 * CYLINDER, and those two numbers come from different vertices -- the widest is
 * a guard-petal tip lying low, the tallest is the heart tip sitting on the axis.
 * Nothing is at the corner where they meet, so the cylinder over-bounds the
 * vertical silhouette by ~1.3x and the fit solve gives that away as empty void.
 *
 * Both poses go in: the bud stands taller than the open bloom, so a hull of the
 * open pose alone would clip during the load morph.
 *
 * Why the runtime may sample this at discrete azimuths and still be safe: for a
 * FIXED azimuth phi, (r, y) -> (r*cos phi, r*sin phi, y) is LINEAR, so the
 * revolved cross-section is a linear image of this polygon and its extremes are
 * images of these vertices. Between sampled azimuths the radial error is only
 * r*(1 - cos(step/2)), ~0.2% at 48 steps.
 */
function profileHull(open, furled) {
  const points = [];
  for (const positions of [open, furled]) {
    for (let i = 0; i < positions.length; i += 3) {
      points.push([Math.hypot(positions[i], positions[i + 2]), positions[i + 1]]);
    }
  }
  const hull = convexHull(points);
  // Round hard: this is a bound, not a measurement, and it ships as JSON in
  // extras. Away from zero so rounding can only ever grow the polygon.
  return hull.map(([r, y]) => [
    Math.ceil(r * 10000) / 10000,
    y >= 0 ? Math.ceil(y * 10000) / 10000 : Math.floor(y * 10000) / 10000,
  ]);
}

/**
 * Assemble, compress, write and verify assets/rose.glb.
 *
 * @param positions Float32Array(nv*3) open pose, glTF Y-up, origin on the spin axis
 * @param deltas    Float32Array(nv*3) furled minus open
 * @param rose      Uint8Array(nv*4)   petal index / rim / boundary / occlusion
 * @param rose2     Uint8Array(nv*4)   midrib / reserved
 * @param indices   Uint32Array(nt*3)  from the OPEN pose's triangulation
 * @param meta      { plates:number[], islands:number, plate:string, caption:string, source:string }
 */
export async function writeRoseGlb({ positions, deltas, rose, rose2, indices, meta, outPath }) {
  const nv = positions.length / 3;
  const nt = indices.length / 3;

  if (deltas.length !== positions.length) throw new Error('deltas/positions length mismatch');
  if (rose.length !== nv * 4) throw new Error(`_ROSE length mismatch: ${rose.length} != ${nv * 4}`);
  if (rose2.length !== nv * 4) throw new Error(`_ROSE2 length mismatch: ${rose2.length} != ${nv * 4}`);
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
  const scaledFurled = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i++) scaledFurled[i] = (positions[i] + deltas[i]) * scale;
  const radialExtent = radialExtentOf(scaled);
  const axialExtent = axialExtentOf(scaled);
  const profile = profileHull(scaled, scaledFurled);

  const doc = new Document();
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  const buffer = doc.createBuffer();

  const posAcc = doc.createAccessor('POSITION').setArray(qPos).setType('VEC3').setNormalized(true).setBuffer(buffer);
  const roseAcc = doc.createAccessor('_ROSE').setArray(rose).setType('VEC4').setNormalized(true).setBuffer(buffer);
  const rose2Acc = doc.createAccessor('_ROSE2').setArray(rose2).setType('VEC4').setNormalized(true).setBuffer(buffer);
  const idxArray = nv < 65536 ? new Uint16Array(indices) : new Uint32Array(indices);
  const idxAcc = doc.createAccessor('indices').setArray(idxArray).setType('SCALAR').setBuffer(buffer);
  const deltaAcc = doc.createAccessor('FURLED').setArray(qDelta).setType('VEC3').setNormalized(true).setBuffer(buffer);

  const target = doc.createPrimitiveTarget('Furled').setAttribute('POSITION', deltaAcc);
  const prim = doc
    .createPrimitive()
    .setMode(Primitive.Mode.TRIANGLES)
    .setAttribute('POSITION', posAcc)
    .setAttribute('_ROSE', roseAcc)
    .setAttribute('_ROSE2', rose2Acc)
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
    // 2: _ROSE.w carries baked occlusion. A version 1 asset has it at zero,
    // which the shader reads as unoccluded -- so a stale glb degrades to the
    // pre-occlusion print rather than to something broken.
    // 3: `profile` is present, and plate indices were renumbered for crimson.
    // Unlike 1 -> 2 this one is NOT a graceful degradation: a version 2 asset's
    // plate 3 means bone, which now means crimson. rose-mesh.ts hard-errors
    // below 3 rather than printing two thirds of the bloom in the wrong ink.
    rose: {
      version: 3,
      islands: meta.islands,
      plates: meta.plates,
      // Additive since version 3: true for the wound heart's spiral segments
      // (islands whose attachment the generator painted into `Base`). The
      // renderer softens the crimson wedge there. Absent/empty degrades to
      // "no heart islands", which is the pre-spiral behaviour.
      heart: meta.heart ?? [],
      radialExtent,
      axialExtent,
      profile,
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

  const report = await verify({ outPath, io, nv, nt, rose, rose2, extras, scale, radialExtent, axialExtent });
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
async function verify({ outPath, io, nv, nt, rose, rose2, extras, scale, radialExtent, axialExtent }) {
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

  // Both attributes must be byte-identical. reorder() permutes, so compare as a
  // multiset rather than element-wise.
  //
  // The key spans BOTH attributes, 8 bytes per vertex, rather than checking each
  // one separately. Two independent per-attribute multisets cannot see the
  // failure that actually matters here -- _ROSE and _ROSE2 being permuted
  // DIFFERENTLY, which leaves each one individually intact while silently
  // pairing every vertex's midrib with another vertex's petal.
  const rtRoseArr = rtRose.getArray();
  const rtRose2 = prim.getAttribute('_ROSE2');
  if (!rtRose2) throw new Error('verify: _ROSE2 attribute did not survive the write');
  const rtRose2Arr = rtRose2.getArray();
  for (const [name, arr, acc] of [
    ['_ROSE', rtRoseArr, rtRose],
    ['_ROSE2', rtRose2Arr, rtRose2],
  ]) {
    if (arr.constructor !== Uint8Array) {
      throw new Error(
        `verify: ${name} came back as ${arr.constructor.name}, expected Uint8Array -- it was requantized`,
      );
    }
    if (!acc.getNormalized()) throw new Error(`verify: ${name} lost its normalized flag`);
  }
  const key = (a, b, i) => `${a[i]},${a[i + 1]},${a[i + 2]},${a[i + 3]}|${b[i]},${b[i + 1]},${b[i + 2]},${b[i + 3]}`;
  const before = new Map();
  for (let i = 0; i < rose.length; i += 4) {
    const k = key(rose, rose2, i);
    before.set(k, (before.get(k) ?? 0) + 1);
  }
  for (let i = 0; i < rtRoseArr.length; i += 4) {
    const k = key(rtRoseArr, rtRose2Arr, i);
    const n = before.get(k);
    if (!n) throw new Error(`verify: vertex [${k}] appeared after the round trip -- data was rewritten or desynced`);
    before.set(k, n - 1);
  }
  for (const [k, n] of before) {
    if (n !== 0) throw new Error(`verify: vertex [${k}] lost ${n} instances in the round trip`);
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
    profilePoints: extras.rose.profile.length,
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
  // The fit solve samples this at 48 azimuths across 4 poses on every resize,
  // so the count is a cost as well as a fidelity number. Tens is expected.
  console.log(`  profile     ${report.profilePoints} hull points`);
  console.log(`  plates      ${PLATE_NAMES.map((n, i) => `${n} ${pct(report.plateVertexHistogram[i])}`).join('  ')}`);
  console.log(`  size        ${kb(report.bytes)} raw / ${kb(report.gzip)} gzipped`);
  // Per VERTEX, because that is the lever. Positions 6B + morph deltas 6B +
  // _ROSE 4B is 16 bytes a vertex against 6 bytes a triangle for indices, so
  // the vertex count is what actually decides whether this fits. Watch this
  // number rather than the triangle count as the sculpt grows.
  console.log(`  density     ${(report.gzip / report.vertices).toFixed(2)} gzipped bytes/vertex`);

  if (report.gzip > GZIP_BUDGET_BYTES) {
    throw new Error(
      `budget exceeded: ${kb(report.gzip)} gzipped > ${kb(GZIP_BUDGET_BYTES)} ` +
        `at ${(report.gzip / report.vertices).toFixed(2)} bytes/vertex over ` +
        `${report.vertices.toLocaleString()} vertices. Cut VERTICES first -- see ` +
        `docs/rose-spec.md rule 21.`,
    );
  }
  const headroom = ((1 - report.gzip / GZIP_BUDGET_BYTES) * 100).toFixed(0);
  console.log(`  budget      ok, ${headroom}% headroom\n`);
}
