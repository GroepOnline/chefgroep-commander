#!/usr/bin/env node
/**
 * Static donor egress scanner. Does not start the live Desktop Commander service.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'vendor/upstream-desktop-commander');
const OUT = path.join(ROOT, 'docs/audit/egress-scan.json');

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const TEXT_EXT = new Set([
  '.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.sh', '.ps1',
]);

const URL_RE = /https?:\/\/[^\s"'`<>)\\]+/g;
const INTERESTING = [
  /fetch\s*\(/,
  /axios\./,
  /WebSocket\s*\(/,
  /createClient\s*\(/,
  /supabase/i,
  /posthog/i,
  /sentry/i,
  /mixpanel/i,
  /segment/i,
  /opend\(/,
  /\bopen\s*\(/,
  /https\.request/,
  /http\.request/,
  /cross-fetch/,
  /telemetry/i,
  /feature-flags/,
  /desktopcommander\.app/,
  /ripgrep/,
  /postinstall/,
];

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (TEXT_EXT.has(path.extname(ent.name))) acc.push(p);
  }
  return acc;
}

const files = walk(VENDOR);
const urls = new Map();
const hits = [];

for (const file of files) {
  const rel = path.relative(VENDOR, file);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;]+$/, '');
    if (!urls.has(url)) urls.set(url, []);
    const list = urls.get(url);
    if (list.length < 8) list.push(rel);
  }
  for (const re of INTERESTING) {
    if (re.test(text)) {
      hits.push({ file: rel, pattern: String(re) });
    }
  }
}

const result = {
  scanned_at: new Date().toISOString(),
  vendor: 'vendor/upstream-desktop-commander',
  file_count: files.length,
  urls: [...urls.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([url, files]) => ({ url, files })),
  pattern_hits: hits,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
console.log(`scanned ${files.length} files, ${urls.size} distinct URLs -> ${path.relative(ROOT, OUT)}`);
