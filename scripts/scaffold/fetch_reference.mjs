/**
 * Download sculpting reference into reference/ (gitignored).
 *
 *   node scripts/scaffold/fetch_reference.mjs
 *
 * The BYTES are not in git -- they are large, and they are not the deliverable.
 * The MANIFEST is, so the reference set is reproducible from a clean clone.
 *
 * Everything here is public domain. Titles are resolved through the Commons API
 * at run time rather than hardcoding upload.wikimedia.org paths, because those
 * move; the API also hands back the licence and credit, which get written into
 * reference/CREDITS.md so provenance survives even though the files do not.
 *
 * On what this reference is FOR, since it drives the choice of images:
 *
 *   Redouté's plates are the most accurate rose drawing ever made and are the
 *   aesthetic this whole piece imitates. But he died in 1840 and hybrid teas
 *   date from 1867, so he never drew one. A centifolia is GLOBULAR -- a packed
 *   sphere of petals -- where docs/rose-spec.md asks for HIGH-CENTERED, a
 *   furled cone standing above reflexed guard petals. Use the plates for petal
 *   shape, margin, calyx and packing. Do not copy their overall form.
 *
 *   The nursery catalogue chromolithographs are the form reference. They are
 *   hybrid teas, drawn to show the high centre off, and they are literally
 *   chromolithographs -- flat spot inks, no gray -- which is the exact idiom
 *   the renderer imitates. What survives their printing process is what will
 *   survive ours.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve(process.cwd(), 'reference/images');
const API = 'https://commons.wikimedia.org/w/api.php';

/** Commons File: titles. Every one verified public domain. */
const PLATES = [
  // Redouté and contemporaries -- petal shape, margin, calyx, packing.
  'File:Rosa centifolia Burgundiaca.jpg',
  'File:Redoute - Rosa centifolia foliacea.jpg',
  'File:Rosa Centifolia Anglica rubra (Rosier de Cumberland) - Redouté, Pierre-Joseph - btv1b10568049b.jpg',
];

const CHROMOS = [
  // Period nursery catalogues -- hybrid tea FORM, and the print idiom itself.
  'File:Dingee guide to rose culture (1913) (20945689712).jpg',
  'File:Dingee guide to rose culture (1916) (20769186359).jpg',
  'File:Conard star roses - autumn 1924 (1924) (20489422058).jpg',
  'File:Autumn edition 1925 - our new guide to rose culture (1925) (20163249758).jpg',
  'File:Catalogue (1902) (20375753270).jpg',
];

const GROUPS = [
  ['plate', PLATES],
  ['chromo', CHROMOS],
];

function slug(title, group, i) {
  const ext = title.slice(title.lastIndexOf('.'));
  return `${group}-${String(i + 1).padStart(2, '0')}${ext.toLowerCase()}`;
}

async function imageinfo(titles) {
  const url = new URL(API);
  url.searchParams.set('action', 'query');
  url.searchParams.set('titles', titles.join('|'));
  url.searchParams.set('prop', 'imageinfo');
  url.searchParams.set('iiprop', 'url|size|extmetadata');
  url.searchParams.set('format', 'json');
  url.searchParams.set('origin', '*');

  const res = await fetch(url, { headers: { 'User-Agent': 'portfolio-rose-reference/1.0' } });
  if (!res.ok) throw new Error(`Commons API returned ${res.status}`);
  const body = await res.json();
  return Object.values(body.query?.pages ?? {});
}

function meta(page, key) {
  const raw = page.imageinfo?.[0]?.extmetadata?.[key]?.value ?? '';
  return raw.replace(/<[^>]*>/g, '').trim();
}

mkdirSync(OUT, { recursive: true });

const credits = [];
let ok = 0;
let failed = 0;

for (const [group, titles] of GROUPS) {
  const pages = await imageinfo(titles);
  // The API returns pages in its own order, so match back by title.
  const byTitle = new Map(pages.map((p) => [p.title, p]));

  for (const [i, title] of titles.entries()) {
    const page = byTitle.get(title);
    if (!page?.imageinfo?.[0]) {
      console.warn(`  MISSING  ${title}`);
      failed++;
      continue;
    }
    const info = page.imageinfo[0];
    const name = slug(title, group, i);
    const bytes = await fetch(info.url, {
      headers: { 'User-Agent': 'portfolio-rose-reference/1.0' },
    });
    if (!bytes.ok) {
      console.warn(`  FAILED   ${title} (${bytes.status})`);
      failed++;
      continue;
    }
    writeFileSync(resolve(OUT, name), Buffer.from(await bytes.arrayBuffer()));
    const license = meta(page, 'LicenseShortName') || 'see Commons';
    console.log(`  ${name.padEnd(14)} ${info.width}x${info.height}  ${license}`);
    credits.push({
      file: name,
      title,
      license,
      credit: meta(page, 'Credit'),
      artist: meta(page, 'Artist'),
      url: info.descriptionurl,
    });
    ok++;
  }
}

writeFileSync(
  resolve(process.cwd(), 'reference/CREDITS.md'),
  `# Reference credits\n\n` +
    `Sculpting reference only. Never shipped -- the bake ignores every object not\n` +
    `named \`Rose\`, and \`reference/\` is gitignored. Regenerate with\n` +
    `\`node scripts/scaffold/fetch_reference.mjs\`.\n\n` +
    credits
      .map((c) => `- **${c.file}** — ${c.title}\n  - ${c.license}${c.artist ? ` · ${c.artist}` : ''}\n  - ${c.url}`)
      .join('\n') +
    '\n',
);

console.log(`\n  ${ok} downloaded, ${failed} failed -> reference/images/`);
console.log('  credits -> reference/CREDITS.md');
if (ok) console.log('\n  Next: blender -b --factory-startup -P scripts/scaffold/make_reference_blend.py');
