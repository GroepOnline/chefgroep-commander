import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packagePlugin, PLUGIN_SKILLS } from '../../scripts/package-chatgpt-plugin.mjs';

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
  assert.deepEqual(manifest.extensions['com.openai'].interface, compatibility.interface);
  assert.equal(compatibility.skills, './skills/');
  assert.equal(compatibility.mcpServers, './mcp.json');
  assert.deepEqual(fs.readdirSync(path.join(output, 'skills')).sort(), [...PLUGIN_SKILLS].sort());
  for (const name of PLUGIN_SKILLS) {
    const skill = path.join(output, 'skills', name, 'SKILL.md');
    assert.equal(fs.lstatSync(skill).isFile(), true);
    assert.match(fs.readFileSync(skill, 'utf8'), new RegExp(`^---\\nname: ${name}\\n`));
  }
  assert.equal(result.skills.length, 9);
  assert.deepEqual(mcp.mcpServers, {
    commander: { type: 'streamable-http', url: 'https://commander.example/mcp' },
  });
  const original = fs.readFileSync(path.join(output, 'mcp.json'), 'utf8');
  assert.throws(() => packagePlugin({ mcpUrl: 'https://different.example/mcp', output }), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(output, 'mcp.json'), 'utf8'), original);
});

test('registered OpenAI mapping is explicit and optional, never a fabricated connection', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-app-mapping-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  assert.throws(
    () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId: '../token' }),
    /app ID/
  );
  assert.equal(fs.existsSync(output), false);
  const appId = 'plugin_asdk_app_fixture123';
  const sourceSha = 'a'.repeat(40);
  assert.throws(
    () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, sourceSha: 'main' }),
    /source SHA/
  );
  assert.equal(fs.existsSync(output), false);
  packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId, sourceSha });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, '.app.json'))), {
    apps: { commander: { id: appId } },
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  assert.equal(manifest.extensions['com.openai'].apps, './.app.json');
  const release = JSON.parse(fs.readFileSync(path.join(output, 'release-manifest.json')));
  assert.equal(release.git_sha, sourceSha);
  assert.equal(release.version, manifest.version);
  assert.deepEqual(release.skills, [...PLUGIN_SKILLS]);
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
