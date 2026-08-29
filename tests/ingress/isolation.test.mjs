import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { reservePort } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

test('commanderd and protocol have no OpenAI or tunnel-client dependency', () => {
  const files = [
    ...walk(path.join(ROOT, 'crates/commanderd')),
    ...walk(path.join(ROOT, 'crates/protocol')),
    ...walk(path.join(ROOT, 'packages/protocol')),
  ];
  const needles = [/openai/i, /tunnel-client/i, /CONTROL_PLANE_API_KEY/, /chatgpttunnel/i];
  for (const file of files) {
    if (!/\.(rs|js|json|toml)$/.test(file)) continue;
    if (file.endsWith('Cargo.lock')) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of needles) {
      if (file.includes('README') && needle.source === 'openai') continue;
      assert.doesNotMatch(text, needle, `${path.relative(ROOT, file)} matched ${needle}`);
    }
  }
  const schema = fs.readFileSync(path.join(ROOT, 'packages/protocol/schema/v1.json'), 'utf8');
  assert.doesNotMatch(schema, /openai|tunnel_id|chatgpt/i);
});

test('gateway source starts without importing tunnel-client or openai ingress', () => {
  const files = walk(path.join(ROOT, 'packages/gateway')).filter((file) => /\.(mjs|js)$/.test(file));
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /ingress-openai-tunnel|tunnel-client|CONTROL_PLANE_API_KEY/);
  }
});

test('gateway CLI becomes ready without ingress config or tunnel-client on PATH', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-no-ingress-'));
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      COMMANDER_DEVICE_ID: 'dev-no-adapter',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ready: ${output}`)), 4000);
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('commander.gateway.ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', (code) => {
        if (!output.includes('commander.gateway.ready')) {
          clearTimeout(timer);
          reject(new Error(`exited ${code}: ${output}`));
        }
      });
    });
    assert.match(output, /commander\.gateway\.ready/);
    assert.doesNotMatch(output, /tunnel-client/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('mcp-compat stdio entrypoint does not import the openai adapter', () => {
  const src = walk(path.join(ROOT, 'packages/mcp-compat/src'));
  for (const file of src) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /ingress-openai-tunnel|tunnel-client/);
  }
});
