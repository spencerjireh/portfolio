/**
 * Rose bake: rose.blend -> assets/rose.glb
 *
 *   npm run bake
 *   BLENDER=/path/to/Blender npm run bake     # explicit binary
 *   BAKE_BPY=1 npm run bake                   # no Blender.app; uses the bpy wheel via uv
 *
 * Two halves: scripts/bake_mesh.py does the mesh work inside Blender and writes
 * a dumb intermediate, then scripts/lib/rose-glb.mjs packages it as glTF. This
 * file only orchestrates.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printReport, writeRoseGlb } from './lib/rose-glb.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BLEND = resolve(ROOT, 'rose.blend');
const OUT = resolve(ROOT, 'assets/rose.glb');
const BAKE_DIR = resolve(ROOT, '.bake');
const PY = resolve(ROOT, 'scripts/bake_mesh.py');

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
      ['run', '--python', BPY_PYTHON, '--with', `bpy==${BPY_VERSION}`, PY, '--', '--blend', BLEND, '--out', BAKE_DIR],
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
  return spawnSync(binary, ['-b', BLEND, '--factory-startup', '-P', PY, '--', '--out', BAKE_DIR], {
    stdio: 'inherit',
    cwd: ROOT,
  });
}

if (!existsSync(BLEND) && !process.env.BAKE_BPY) {
  die(
    `rose.blend not found at ${BLEND}.\n\n` +
      '  It is the hand-sculpted source of truth and should be in git. Restore it:\n\n' +
      '    git checkout rose.blend\n\n' +
      '  Only if no sculpt has ever existed, emit a fresh starting cage:\n\n' +
      '    blender -b --factory-startup -P scripts/scaffold/make_rose_blend.py -- --out rose.blend',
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
    plate: process.env.ROSE_PLATE ?? 'PL. I',
    caption: process.env.ROSE_CAPTION ?? 'Rosa × odorata',
    source: `rose.blend via Blender ${manifest.blenderVersion}`,
  },
  outPath: OUT,
});

printReport(report, 'rose.blend -> assets/rose.glb');
