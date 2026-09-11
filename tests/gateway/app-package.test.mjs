import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packagePlugin } from '../../scripts/package-chatgpt-plugin.mjs';

test('plugin packaging emits only first-party remote wiring and preserves existing output', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const result = packagePlugin({ mcpUrl: 'https://commander.example/mcp', output });
  assert.equal(result.submitted, false);
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  assert.equal(manifest.name, 'chefgroep-commander');
  const compatibility = JSON.parse(fs.readFileSync(path.join(output, '.codex-plugin/plugin.json')));
  assert.equal(compatibility.author.name, 'ChefGroep');
  assert.deepEqual(compatibility.interface.capabilities, ['Read', 'Write']);
  assert.deepEqual(mcp.mcpServers, {
    commander: { type: 'streamable-http', url: 'https://commander.example/mcp' },
  });
  const original = fs.readFileSync(path.join(output, 'mcp.json'), 'utf8');
  assert.throws(() => packagePlugin({ mcpUrl: 'https://different.example/mcp', output }), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(output, 'mcp.json'), 'utf8'), original);
});

test('plugin packaging rejects secret-bearing or non-HTTPS destinations before writing', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-invalid-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  for (const mcpUrl of [
    'http://localhost/mcp',
    'https://user:secret@example.com/mcp',
    'https://example.com/mcp?token=secret',
    'https://example.com/mcp#token',
    'https://example.com/other',
  ]) {
    assert.throws(() => packagePlugin({ mcpUrl, output }), /MCP URL/);
    assert.equal(fs.existsSync(output), false);
  }
});
