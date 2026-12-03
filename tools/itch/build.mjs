// Builds the itch.io upload: one index.html in a zip.
// itch serves an upload from its own folder (/html/<id>/index.html), so links that start at the
// site root would miss. Icons and the database library point at the live site instead, and the install manifest is left
// out, because a game inside itch's frame can't be added to a home screen anyway.
// Run: node tools/itch/build.mjs   ->  dist/tree-battle-itch.zip
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = 'https://tree-battle.netlify.app';
let html = readFileSync(join(root, 'public', 'index.html'), 'utf8');

const swaps = [
  ['<link rel="icon" href="/favicon.ico" sizes="any">', `<link rel="icon" href="${SITE}/favicon.ico" sizes="any">`],
  ['<link rel="apple-touch-icon" href="/apple-touch-icon.png">', `<link rel="apple-touch-icon" href="${SITE}/apple-touch-icon.png">`],
  ['<link rel="manifest" href="/manifest.webmanifest">\n', ''],
  ["loadScript('/vendor/supabase-js-2.120.0.js')", `loadScript('${SITE}/vendor/supabase-js-2.120.0.js')`],
];
for (const [from, to] of swaps) {
  if (!html.includes(from)) throw new Error(`itch build: expected to find ${from.trim()}`);
  html = html.replace(from, to);
}
for (const must of [`SHARE_URL: '${SITE}'`, "PORTAL: ''"]) {
  if (!html.includes(must)) throw new Error(`itch build: index.html should contain ${must}`);
}

const out = join(root, 'dist', 'itch');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), html);
const zip = join(root, 'dist', 'tree-battle-itch.zip');
rmSync(zip, { force: true });
execFileSync('zip', ['-q', '-j', '-9', zip, join(out, 'index.html')]);
console.log(`itch build: ${zip} (${Math.round(html.length / 1024)} KB of HTML)`);
