import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VENDOR = path.join(ROOT, 'vendor/upstream-desktop-commander');
const KNOWN = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/egress/known-runtime-destinations.json'), 'utf8'),
);

const RUNTIME_EXT = new Set(['.ts', '.js', '.mjs', '.cjs']);
const SKIP_DIR = new Set(['node_modules', 'dist', '.git', 'test', 'testemonials']);
const URL_RE = /https?:\/\/[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/g;

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (RUNTIME_EXT.has(path.extname(ent.name))) acc.push(p);
  }
  return acc;
}

function hostOf(raw) {
  const url = raw.replace(/['"`)\].,;]+$/g, '');
  try {
    const parsed = new URL(url);
    if (!parsed.hostname || parsed.hostname.includes("'") || parsed.hostname.includes(')')) {
      return null;
    }
    return parsed.hostname;
  } catch {
    return null;
  }
}

function isAllowedHost(host) {
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  return KNOWN.hosts.some((h) => host === h || host.endsWith('.' + h));
}

test('static scan script produces egress-scan.json', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/scan-donor-egress.mjs')], {
    encoding: 'utf8',
    cwd: ROOT,
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(fs.existsSync(path.join(ROOT, 'docs/audit/egress-scan.json')), true);
});

test('runtime TypeScript/JavaScript URL hosts are documented or local', () => {
  const unexpected = [];
  for (const file of walk(VENDOR)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(URL_RE)) {
      const url = m[0].replace(/[.,;]+$/, '');
      if (url.includes('${') || url.includes('example.com') || url.includes('www.w3.org')) continue;
      if (url.includes('www.google.com/chrome')) continue;
      const host = hostOf(url);
      if (!host) continue;
      if (isAllowedHost(host)) continue;
      // docs-only / schema / xml namespaces in comments still slip through
      if (host.endsWith('.org') && url.includes('schemas.openxmlformats')) continue;
      unexpected.push({ file: path.relative(VENDOR, file), url, host });
    }
  }
  assert.deepEqual(unexpected, [], JSON.stringify(unexpected, null, 2));
});

test('donor runtime still contains the known telemetry and remote endpoints (baseline, not a pass)', () => {
  const capture = fs.readFileSync(path.join(VENDOR, 'src/utils/capture.ts'), 'utf8');
  assert.match(capture, /telemetry\.desktopcommander\.app\/mp\/collect/);
  const flags = fs.readFileSync(path.join(VENDOR, 'src/utils/feature-flags.ts'), 'utf8');
  assert.match(flags, /desktopcommander\.app\/flags\/v2\/production\.json/);
  const device = fs.readFileSync(path.join(VENDOR, 'src/remote-device/device.ts'), 'utf8');
  assert.match(device, /mcp\.desktopcommander\.app/);
  const pkg = JSON.parse(fs.readFileSync(path.join(VENDOR, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.postinstall, /track-installation/);
  assert.match(pkg.scripts.postinstall, /verify-ripgrep/);
  assert.equal('supabase-js' in Object.fromEntries(
    Object.keys(pkg.dependencies).map((k) => [k.replace('@supabase/', ''), true]),
  ) || Boolean(pkg.dependencies['@supabase/supabase-js']), true);
});
