#!/usr/bin/env node
/**
 * Bake the CMS bundle into the build.
 *
 * The sheet used to be set from a cross-origin fetch on the critical path:
 * DNS, TLS and a round trip to folionaut before a single row could render.
 * This pulls the same bundle at build time and writes it to public/, so the
 * shipped site serves its content same-origin from the same nginx as the HTML.
 *
 * The runtime still revalidates against the live API in the background, so
 * editing content in the CMS keeps working without a rebuild — it just no
 * longer blocks the first paint.
 *
 * A failed bake is not a failed build: an existing content.json is left in
 * place, and if there is none the client falls back to the API as before.
 */

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'content.json');
const API = process.env.CONTENT_API ?? 'https://folionaut.spencerjireh.com/api/v1';
const TIMEOUT_MS = 15_000;

const KEYS = ['bio', 'education', 'link', 'experience', 'skill', 'hobby', 'project', 'contact'];

async function main() {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(`${API}/content/bundle`, { signal });
  if (!res.ok) throw new Error(`API responded ${res.status}`);

  const json = await res.json();
  const data = json.data ?? json;

  const missing = KEYS.filter((k) => !Array.isArray(data[k]));
  if (missing.length) throw new Error(`bundle is missing: ${missing.join(', ')}`);

  const counts = KEYS.map((k) => `${k} ${data[k].length}`).join(', ');
  if (data.project.length === 0 || data.experience.length === 0) {
    throw new Error(`bundle looks empty (${counts})`);
  }

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(data));
  console.log(`baked public/content.json — ${counts}`);
}

main().catch((err) => {
  const kept = existsSync(OUT) ? 'keeping the existing public/content.json' : 'the client will fall back to the API';
  console.warn(`content bake failed (${err.message}); ${kept}`);
  process.exit(0);
});
