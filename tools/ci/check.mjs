// Repo health checks for Tree Battle and RNGERS. No dependencies: run with `node tools/ci/check.mjs`.
// 1. Every inline <script> in every shipped HTML page parses.
// 2. Every JSON / webmanifest file parses.
// 3. Local links and images in the static pages point at files that exist.
// 4. No server-side secrets are committed (publishable keys are fine).
// 5. The single-file games stay inside a size budget.
import { readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { join, extname, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const SKIP = new Set(['.git', 'node_modules', '.netlify', '.vercel']);
const failures = [];
const warnings = [];
const fail = (m) => failures.push(m);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ROOT);
const rel = (p) => relative(ROOT, p);
const tmp = mkdtempSync(join(tmpdir(), 'tb-ci-'));

// 1. Inline scripts
let scriptCount = 0;
for (const f of files.filter((p) => extname(p) === '.html')) {
  const html = readFileSync(f, 'utf8');
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m, i = 0;
  while ((m = re.exec(html))) {
    const attrs = m[1], code = m[2];
    i++;
    if (/\bsrc\s*=/.test(attrs) || !code.trim()) continue;
    const type = (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs) || [])[1] || '';
    if (type && !/^(text\/javascript|module|application\/javascript)$/i.test(type)) {
      if (/json/i.test(type)) { try { JSON.parse(code); } catch (e) { fail(`${rel(f)} script #${i}: JSON does not parse (${e.message})`); } }
      continue;
    }
    const file = join(tmp, `s${scriptCount++}.${type === 'module' ? 'mjs' : 'js'}`);
    writeFileSync(file, code);
    try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
    catch (e) { fail(`${rel(f)} script #${i} does not parse:\n${String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')}`); }
  }
}

// 2. JSON
for (const f of files.filter((p) => ['.json', '.webmanifest'].includes(extname(p)))) {
  try { JSON.parse(readFileSync(f, 'utf8')); } catch (e) { fail(`${rel(f)}: ${e.message}`); }
}

// 3. Local links in the static pages (the games build their links at runtime, so only plain pages are checked)
const pages = files.filter((p) => extname(p) === '.html' && !/(^|\/)index\.html$/.test(rel(p)));
for (const f of pages) {
  const html = readFileSync(f, 'utf8');
  const site = rel(f).startsWith('rngers/') ? join(ROOT, 'rngers') : join(ROOT, 'public');
  for (const [, url] of html.matchAll(/\b(?:href|src)\s*=\s*"([^"#?]+)/g)) {
    if (/^(https?:|mailto:|data:|tel:)/.test(url)) continue;
    let target = url.startsWith('/') ? join(site, url) : join(dirname(f), url);
    if (url.endsWith('/')) target = join(target, 'index.html');
    if (!existsSync(target)) fail(`${rel(f)}: link "${url}" points at a missing file`);
  }
}

// 4. Secrets. Supabase publishable keys (sb_publishable_) and anon JWTs are meant to be public.
const textExt = new Set(['.html', '.js', '.mjs', '.ts', '.sql', '.md', '.toml', '.json', '.webmanifest', '.yml', '.yaml', '.txt', '.xml', '.css']);
const secretPatterns = [
  [/sb_secret_[A-Za-z0-9_-]{10,}/, 'Supabase secret key'],
  [/\bsk_live_[A-Za-z0-9]{10,}/, 'Stripe live secret key'],
  [/\brk_live_[A-Za-z0-9]{10,}/, 'Stripe restricted key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
];
for (const f of files.filter((p) => textExt.has(extname(p)) && !rel(p).startsWith('tools/ci/'))) {
  const text = readFileSync(f, 'utf8');
  for (const [re, label] of secretPatterns) if (re.test(text)) fail(`${rel(f)}: looks like a ${label}. Remove it and rotate the key.`);
  for (const [jwt] of text.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g)) {
    try {
      const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
      if (payload.role === 'service_role') fail(`${rel(f)}: contains a Supabase service_role key. Remove it and rotate the key.`);
    } catch { /* not a JWT */ }
  }
}
for (const f of files) if (/(^|\/)\.env(\.|$)/.test(rel(f)) && !rel(f).endsWith('.example')) fail(`${rel(f)}: .env files must not be committed`);

// 5. Size budget for the single-file games (warn at 600 KB, fail at 1.5 MB)
for (const g of ['public/index.html', 'rngers/index.html']) {
  const p = join(ROOT, g);
  if (!existsSync(p)) continue;
  const kb = Math.round(statSync(p).size / 1024);
  if (kb > 1536) fail(`${g} is ${kb} KB, over the 1.5 MB budget for a phone-first single file`);
  else if (kb > 600) warnings.push(`${g} is ${kb} KB; keep an eye on first-load time on phones`);
}

for (const w of warnings) console.log(`warning: ${w}`);
if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n`);
  for (const f of failures) console.error(`- ${f}\n`);
  process.exit(1);
}
console.log(`ok: ${scriptCount} inline scripts parse, ${pages.length} static pages link cleanly, no secrets found`);
