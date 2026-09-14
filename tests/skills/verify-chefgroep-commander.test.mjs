import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKILL_DIR = path.join(ROOT, '.cursor/skills/verify-chefgroep-commander');
const HELPER = path.join(SKILL_DIR, 'helpers/drive-mcp.mjs');
const FEATURES = path.join(SKILL_DIR, 'features');

test('verify-chefgroep-commander drives loopback MCP, not a web UI', () => {
  const body = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.match(body, /\nname: verify-chefgroep-commander\n/);
  for (const heading of [
    '## Launch',
    '## Doctor',
    '## Drive',
    '## Evidence',
    '## Cleanup',
    '## Helpers',
  ]) {
    assert.match(body, new RegExp(`^${heading}$`, 'm'), heading);
  }
  assert.match(body, /127\.0\.0\.1:18791/);
  assert.match(body, /Never kill this process by name/);
  assert.match(body, /Streamable HTTP/);
  assert.match(body, /helpers\/drive-mcp\.mjs/);
  assert.match(body, /Do not\n`pkill -f gateway`/);
});

test('verify feature map uses the four-section contract', () => {
  const index = fs.readFileSync(path.join(FEATURES, 'README.md'), 'utf8');
  assert.match(index, /\[Doctor and healthz\]\(\.\/healthz\.md\)/);
  assert.match(index, /\[MCP session\]\(\.\/mcp-session\.md\)/);
  assert.match(index, /\[machine\.run\]\(\.\/machine-run\.md\)/);
  assert.match(index, /\[machine\.screenshot\]\(\.\/screenshot\.md\)/);
  for (const file of ['healthz.md', 'mcp-session.md', 'machine-run.md', 'screenshot.md']) {
    const body = fs.readFileSync(path.join(FEATURES, file), 'utf8');
    assert.match(body, /^# /m);
    assert.match(body, /^## Sub-features$/m);
    assert.match(body, /^## How to get to it \(user POV\)$/m);
    assert.match(body, /^## Driving it with drive-mcp$/m);
    assert.match(body, /^## Gotchas$/m);
  }
});

test('verify helper is executable lint/test wiring and never logs tokens', () => {
  assert.equal(fs.existsSync(HELPER), true);
  const src = fs.readFileSync(HELPER, 'utf8');
  assert.doesNotMatch(src, /console\.log\(.*TOKEN/);
  assert.doesNotMatch(src, /printenv COMMANDER_MCP_TOKEN/);
  assert.match(src, /never printed/);
  assert.match(src, /--allow-shared-mutation/);
  assert.match(src, /name: 'verify-chefgroep-commander'/);
  assert.match(src, /AbortSignal\.timeout/);
  assert.match(src, /requireLoopbackMcpUrl/);
  assert.match(src, /initializeVerifyClient/);
  assert.doesNotMatch(src, /client\.initialize\(\)/);
  assert.match(src, /verify-shared-session/);
  assert.doesNotMatch(src, /action: 'cancel'/);
  assert.match(src, /classifyScreenshotSkip/);
  assert.match(src, /decodeScreenshotResult/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /tests\/skills\/\*\.test\.mjs/);
  assert.match(
    pkg.scripts.lint,
    /\.cursor\/skills\/verify-chefgroep-commander\/helpers\/drive-mcp\.mjs/
  );
  const helpersDir = path.join(ROOT, '.cursor/skills');
  const helpers = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(abs);
      else if (entry.name.endsWith('.mjs') && dir.endsWith(`${path.sep}helpers`)) helpers.push(abs);
    }
  }
  visit(helpersDir);
  for (const abs of helpers) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    assert.match(pkg.scripts.lint, new RegExp(rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), rel);
  }
});

function runHelper(args) {
  return spawnSync(process.execPath, [HELPER, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  });
}

test('helper refuses non-loopback and userinfo URLs before fetch', () => {
  const remote = runHelper(['--feature', 'healthz', '--url', 'http://example.com/mcp']);
  assert.notEqual(remote.status, 0);
  assert.match(remote.stderr, /commander_url_not_loopback/);

  const userinfo = runHelper([
    '--feature',
    'healthz',
    '--url',
    'http://user:secret@127.0.0.1:18791/mcp',
  ]);
  assert.notEqual(userinfo.status, 0);
  assert.match(userinfo.stderr, /commander_url_invalid/);
  assert.doesNotMatch(`${userinfo.stdout}${userinfo.stderr}`, /secret/);
});

test('machine.run on a shared URL without flags fails closed', () => {
  const result = runHelper(['--feature', 'machine-run', '--url', 'http://127.0.0.1:18791/mcp']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /isolated or --allow-shared-mutation/);
});
