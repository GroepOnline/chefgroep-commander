import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VENDOR = path.join(ROOT, 'vendor/upstream-desktop-commander');

test('donor default allowedDirectories is empty array (dangerous full-fs; not Commander spec)', () => {
  const src = fs.readFileSync(path.join(VENDOR, 'src/config-manager.ts'), 'utf8');
  assert.match(src, /allowedDirectories:\s*\[\]/);
  const fsSrc = fs.readFileSync(path.join(VENDOR, 'src/tools/filesystem.ts'), 'utf8');
  assert.match(fsSrc, /allowedDirectories\.length === 0/);
  assert.match(fsSrc, /os\.homedir\(\)/);
});

test('donor child env copies process.env (Commander invariant is allowlist)', () => {
  const src = fs.readFileSync(path.join(VENDOR, 'src/terminal-manager.ts'), 'utf8');
  assert.match(src, /\.\.\.process\.env/);
});

test('donor telemetry defaults on (opt-out) and posts to vendor proxy', () => {
  const cfg = fs.readFileSync(path.join(VENDOR, 'src/config-manager.ts'), 'utf8');
  assert.match(cfg, /telemetryEnabled:\s*true/);
  const capture = fs.readFileSync(path.join(VENDOR, 'src/utils/capture.ts'), 'utf8');
  assert.match(capture, /TELEMETRY_PROXY_URL/);
});

test('Commander policy docs forbid treating blockedCommands as a sandbox', () => {
  const adr = fs.readFileSync(
    path.join(ROOT, 'docs/adr/ADR-0003-capability-security-not-regex.md'),
    'utf8',
  );
  assert.match(adr, /never the security boundary/i);
  const cmd = fs.readFileSync(path.join(VENDOR, 'src/command-manager.ts'), 'utf8');
  assert.match(cmd, /extractCommands/);
});

test('no production Desktop Commander service is referenced as a test target', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.doesNotMatch(ci, /desktop-commander-remote/);
  assert.doesNotMatch(ci, /systemctl .*desktop-commander/);
});
