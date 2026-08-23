/**
 * Print bake: a .blend -> a baked .glb, per target.
 *
 *   npm run bake                              # rose.blend   -> assets/rose.glb
 *   npm run bake:branch                       # branch.blend -> assets/branch.glb
 *   npm run bake:branch -- --no-ao            # extra flags pass through to bake_mesh.py
 *   BLENDER=/path/to/Blender npm run bake     # explicit binary
 *   BAKE_BPY=1 npm run bake                   # no Blender.app; uses the bpy wheel via uv
 *
 * Two halves: scripts/bake_mesh.py does the mesh work inside Blender and writes
 * a dumb intermediate, then scripts/lib/rose-glb.mjs packages it as glTF. This
 * file only orchestrates. Both targets share the same contract; the branch
 * waives the spin-axis centroid check (it has no spin axis) and carries an
 * identity Furled key rather than a bud pose.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printReport, writeRoseGlb } from './lib/rose-glb.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const TARGETS = {
  rose: {
    blend: 'rose.blend',
    out: 'assets/rose.glb',
    scaffold: 'scripts/scaffold/make_rose_blend.py',
    flags: [],
    plate: 'PL. I',
    caption: 'Rosa × odorata',
  },
  branch: {
    blend: 'branch.blend',
    out: 'assets/branch.glb',
    scaffold: 'scripts/scaffold/make_branch_blend.py',
    flags: ['--skip-centroid'],
    plate: 'PL. II',
    caption: 'Ramus cum foliis',
  },
};

const targetName = process.argv[2] ?? 'rose';
const TARGET = TARGETS[targetName];
if (!TARGET) {
  console.error(`\n  unknown bake target "${targetName}" -- one of: ${Object.keys(TARGETS).join(', ')}\n`);
  process.exit(1);
}
/** Extra args after the target pass straight through to bake_mesh.py (e.g. --no-ao). */
const EXTRA_FLAGS = process.argv.slice(3);

const BLEND = resolve(ROOT, TARGET.blend);
const OUT = resolve(ROOT, TARGET.out);
const BAKE_DIR = resolve(ROOT, '.bake');
const PY = resolve(ROOT, 'scripts/bake_mesh.py');
const PY_FLAGS = [...TARGET.flags, ...EXTRA_FLAGS];

// The .blend is saved by this version. Blender does not reliably open files
// from a newer release, and when it half-succeeds it does so silently.
const MIN_BLENDER = [5, 2, 0];
const BPY_VERSION = '5.2.0';
const BPY_PYTHON = '3.13';

function die(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

function findBlender() {
  const candidates = [
    process.env.BLENDER,
    '/Applications/Blender.app/Contents/MacOS/Blender',
    resolve(homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
  ].filter(Boolean);

  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  // Homebrew's cask has no binary stanza so this usually misses, but it costs nothing.
  const which = spawnSync('which', ['blender'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  return null;
}

function checkVersion(binary) {
  const out = spawnSync(binary, ['--version'], { encoding: 'utf8' });
  const match = /Blender\s+(\d+)\.(\d+)\.(\d+)/.exec(out.stdout ?? '');
  if (!match) {
    console.warn('  warning: could not parse the Blender version; proceeding anyway');
    return;
  }
  const version = match.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) {
    if (version[i] > MIN_BLENDER[i]) return;
    if (version[i] < MIN_BLENDER[i]) {
      die(
        `Blender ${version.join('.')} is older than ${MIN_BLENDER.join('.')}, which saved rose.blend. ` +
          'Opening a forward-versioned file can corrupt it silently. Upgrade, or set BLENDER=',
      );
    }
  }
}

function runBlenderMesh() {
  if (process.env.BAKE_BPY) {
    // bpy on PyPI is pinned to a single Python minor, and uv will fetch both
    // without touching the system install.
    console.log(`  running bake_mesh.py under the bpy ${BPY_VERSION} wheel (uv)`);
    return spawnSync(
      'uv',
      [
        'run',
        '--python',
        BPY_PYTHON,
        '--with',
        `bpy==${BPY_VERSION}`,
        PY,
        '--',
        '--blend',
        BLEND,
        '--out',
        BAKE_DIR,
        ...PY_FLAGS,
      ],
      { stdio: 'inherit', cwd: ROOT },
    );
  }

  const binary = findBlender();
  if (!binary) {
    die(
      'Blender not found. Install it with:\n\n' +
        '    brew install --cask blender\n\n' +
        '  or point at an existing install with BLENDER=/path/to/Blender,\n' +
        '  or use the PyPI wheel instead with BAKE_BPY=1 npm run bake',
    );
  }
  checkVersion(binary);
  console.log(`  blender    ${binary}`);

  // --factory-startup so the bake ignores addons and preferences entirely.
  // Without it the result depends on whoever's machine it ran on.
  return spawnSync(binary, ['-b', BLEND, '--factory-startup', '-P', PY, '--', '--out', BAKE_DIR, ...PY_FLAGS], {
    stdio: 'inherit',
    cwd: ROOT,
  });
}

if (!existsSync(BLEND) && !process.env.BAKE_BPY) {
  die(
    `${TARGET.blend} not found at ${BLEND}.\n\n` +
      '  It should be in git. Restore it:\n\n' +
      `    git checkout ${TARGET.blend}\n\n` +
      '  Or regenerate it from its scaffold (the source of truth):\n\n' +
      `    blender -b --factory-startup -P ${TARGET.scaffold} -- --out ${TARGET.blend} --force`,
  );
}

const result = runBlenderMesh();
if (result.error) die(`could not launch the mesh bake: ${result.error.message}`);
if (result.status !== 0) process.exit(result.status ?? 1);

const manifest = JSON.parse(readFileSync(resolve(BAKE_DIR, 'rose.json'), 'utf8'));
const bin = readFileSync(resolve(BAKE_DIR, 'rose.bin'));
const slice = (name, Type) => {
  const { byteOffset, byteLength } = manifest.offsets[name];
  // Copy rather than view: the offsets are 4-byte aligned but Buffer's own
  // byteOffset into the pooled allocation need not be, and a misaligned
  // typed-array view throws.
  return new Type(bin.buffer.slice(bin.byteOffset + byteOffset, bin.byteOffset + byteOffset + byteLength));
};

const report = await writeRoseGlb({
  positions: slice('positions', Float32Array),
  deltas: slice('deltas', Float32Array),
  rose: slice('rose', Uint8Array),
  rose2: slice('rose2', Uint8Array),
  indices: slice('indices', Uint32Array),
  meta: {
    plates: manifest.plates,
    heart: manifest.heart,
    islands: manifest.islands,
    plate: process.env.ROSE_PLATE ?? TARGET.plate,
    caption: process.env.ROSE_CAPTION ?? TARGET.caption,
    source: `${TARGET.blend} via Blender ${manifest.blenderVersion}`,
  },
  outPath: OUT,
});

printReport(report, `${TARGET.blend} -> ${TARGET.out}`);
