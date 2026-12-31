import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';

const URI = 'ui://commander/workspace-v1.html';
const TOKEN = 'app-test-token';
function git(root, ...args) {
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
async function setup(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-app-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');
  await fs.writeFile(path.join(root, 'file.txt'), 'original');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'initial');
  const gw = createGateway({
    deviceId: 'dev-app',
    cwd: root,
    allowedDirectories: [root],
    bearerToken: TOKEN,
    appUi: true,
    ...options,
  });
  const { url } = await gw.listen();
  t.after(async () => {
    await gw.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  let sessionId;
  let id = 0;
  async function rpc(method, params = {}, token = TOKEN) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    sessionId ||= res.headers.get('mcp-session-id');
    return { status: res.status, body: await res.json() };
  }
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'app-test', version: '1' },
  });
  return { root, gw, rpc, initialized, url };
}
const inspect = (root, extra = {}) => ({
  name: 'machine.workspace.inspect',
  arguments: { device_id: 'dev-app', root, ...extra },
});

test('app UI requires bearer authentication before gateway runtime construction', () => {
  assert.throws(() => createGateway({ deviceId: 'dev-app', appUi: true }), /bearer/i);
});

test('authenticated app discovery returns a versioned self-contained MCP resource', async (t) => {
  const { rpc, initialized } = await setup(t);
  assert.deepEqual(initialized.body.result.capabilities.resources, { listChanged: false });
  assert.deepEqual(initialized.body.result.capabilities.extensions, {
    'io.modelcontextprotocol/ui': {
      mimeTypes: ['text/html;profile=mcp-app'],
    },
  });
  assert.equal((await rpc('resources/list', {}, null)).status, 401);
  const listed = await rpc('resources/list');
  assert.equal(listed.body.result.resources[0].uri, URI);
  const read = await rpc('resources/read', { uri: URI });
  const resource = read.body.result.contents[0];
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.text, /ui\/initialize/);
  assert.deepEqual(resource._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  assert.equal(
    (await rpc('resources/read', { uri: 'file:///etc/passwd' })).body.error.code,
    -32002
  );
});

test('app inspector reports actual workspace state and cannot mutate or escape policy', async (t) => {
  const { rpc, root } = await setup(t);
  const result = (await rpc('tools/call', inspect(root))).body.result;
  assert.equal(result.structuredContent.device_id, 'dev-app');
  const normalized = (await rpc('tools/call', inspect(root, { device_id: ' dev-app ' }))).body
    .result;
  assert.equal(normalized.structuredContent.device_id, 'dev-app');
  assert.equal(result.structuredContent.workspace.head_sha, git(root, 'rev-parse', 'HEAD'));
  assert.equal(result.structuredContent.workspace.dirty, false);
  await fs.writeFile(path.join(root, 'file.txt'), 'changed');
  assert.equal(
    (await rpc('tools/call', inspect(root))).body.result.structuredContent.workspace.dirty,
    true
  );
  assert.equal(
    (await rpc('tools/call', inspect(root, { action: 'patch', new_string: 'injected' }))).body.error
      .code,
    -32602
  );
  assert.equal(await fs.readFile(path.join(root, 'file.txt'), 'utf8'), 'changed');
  assert.equal(
    (await rpc('tools/call', inspect(path.dirname(root)))).body.error.data.code,
    'POLICY_DENIED'
  );
  assert.equal(
    (await rpc('tools/call', inspect(root, { device_id: 'missing' }))).body.error.data.code,
    'UNKNOWN_DEVICE'
  );
});

test('read-only UI annotations do not mislabel existing mutating tools', async (t) => {
  const { rpc } = await setup(t);
  const tools = (await rpc('tools/list')).body.result.tools;
  const view = tools.find((x) => x.name === 'machine.workspace.inspect');
  assert.deepEqual(view.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
    idempotentHint: true,
  });
  assert.equal(view._meta.ui.resourceUri, URI);
  assert.equal(view.outputSchema.properties.workspace.type, 'object');
  const inventory = tools.find((x) => x.name === 'machine.devices');
  assert.deepEqual(inventory.annotations, view.annotations);
  for (const tool of tools.filter((x) => ![view.name, inventory.name].includes(x.name))) {
    assert.equal(tool.annotations.readOnlyHint, false, tool.name);
    assert.equal(tool.annotations.idempotentHint, false, tool.name);
  }
});

test('disabled app keeps the existing catalog and rejects resource methods', async (t) => {
  const { rpc, initialized } = await setup(t, { appUi: false });
  assert.equal(initialized.body.result.capabilities.resources, undefined);
  assert.equal(initialized.body.result.capabilities.extensions, undefined);
  assert.equal(
    (await rpc('tools/list')).body.result.tools.some((x) => x.name === 'machine.workspace.inspect'),
    false
  );
  assert.equal((await rpc('resources/list')).body.error.code, -32601);
});

test('app alias preserves explicit remote routing using the canonical identify tool', async (t) => {
  const calls = [];
  const workspace = {
    workspace_id: `ws_${'a'.repeat(32)}`,
    root: '/remote/workspace',
    head_sha: 'b'.repeat(40),
    dirty: false,
    fingerprint: 'c'.repeat(64),
  };
  const remoteRouter = {
    size: 1,
    has: (device) => device === 'dev-remote',
    async forward(device, msg) {
      calls.push({ device, msg });
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          structuredContent: { workspace: { ...workspace, unused_internal: 'must-not-leak' } },
        },
      };
    },
  };
  const { rpc } = await setup(t, { remoteRouter });
  const result = (
    await rpc('tools/call', inspect('/remote/workspace', { device_id: 'dev-remote' }))
  ).body.result;
  assert.equal(calls[0].device, 'dev-remote');
  assert.equal(calls[0].msg.params.name, 'machine.workspace');
  assert.deepEqual(calls[0].msg.params.arguments, {
    device_id: 'dev-remote',
    root: '/remote/workspace',
    action: 'inspect',
  });
  assert.deepEqual(result.structuredContent, { device_id: 'dev-remote', workspace });
});

test('app resource domain accepts only a dedicated HTTPS origin', async (t) => {
  for (const domain of [
    'http://widget.example',
    'https://user:password@widget.example',
    'https://widget.example/path',
    'https://widget.example/?token=secret',
  ]) {
    assert.throws(
      () =>
        createGateway({ deviceId: 'dev-app', appUi: true, bearerToken: TOKEN, appDomain: domain }),
      /HTTPS origin/
    );
  }
  const { rpc } = await setup(t, { appDomain: 'https://widget.example' });
  const result = (await rpc('resources/read', { uri: URI })).body.result;
  assert.equal(result.contents[0]._meta.ui.domain, 'https://widget.example');
});

test('executable app canary proves the protocol without claiming ChatGPT attachment', async (t) => {
  const { collectAppEvidence } = await import('../../scripts/chatgpt-app-canary.mjs');
  const { root, url } = await setup(t);
  const passed = await collectAppEvidence({ url, deviceId: 'dev-app', root, token: TOKEN });
  assert.equal(passed.result, 'pass');
  assert.equal(passed.chatgpt_attachment_verified, false);
  assert.equal(passed.checks.length, 4);
  assert.match(passed.resource_sha256, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(passed).includes(root), false);
  const denied = await collectAppEvidence({ url, deviceId: 'dev-app', root, token: 'wrong' });
  assert.equal(denied.result, 'fail');
  assert.equal(denied.failed_check, 'initialize');
});

test('read-only workspace inspection cannot execute a repository fsmonitor hook', async (t) => {
  const { rpc, root } = await setup(t);
  const hook = path.join(root, 'fsmonitor.sh');
  await fs.writeFile(hook, '#!/bin/sh\nprintf ran > "$0.ran"\n', { mode: 0o700 });
  git(root, 'config', 'core.fsmonitor', hook);
  const result = (await rpc('tools/call', inspect(root))).body;
  assert.ok(result.result?.structuredContent?.workspace);
  await assert.rejects(fs.access(`${hook}.ran`), { code: 'ENOENT' });
});

test('remote tool errors cannot be relabeled as a successful workspace inspection', async (t) => {
  const remoteRouter = {
    size: 1,
    has: (device) => device === 'dev-remote',
    async forward(_device, msg) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: 'private backend diagnostic' }],
          structuredContent: {
            workspace: {
              workspace_id: `ws_${'a'.repeat(32)}`,
              root: '/remote',
              head_sha: 'b'.repeat(40),
              dirty: false,
              fingerprint: 'c'.repeat(64),
            },
          },
        },
      };
    },
  };
  const { rpc } = await setup(t, { remoteRouter });
  const result = (await rpc('tools/call', inspect('/remote', { device_id: 'dev-remote' }))).body
    .result;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  assert.equal(JSON.stringify(result).includes('private backend diagnostic'), false);
});

test('legacy remote targets reject read-only inspection without identify fallback', async (t) => {
  const actions = [];
  const remoteRouter = {
    size: 1,
    has: (device) => device === 'dev-legacy',
    async forward(_device, msg) {
      actions.push(msg.params.arguments.action);
      if (msg.params.arguments.action === 'identify') {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            structuredContent: {
              workspace: {
                workspace_id: `ws_${'a'.repeat(32)}`,
                root: '/legacy',
                head_sha: 'b'.repeat(40),
                dirty: false,
                fingerprint: 'c'.repeat(64),
              },
            },
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32602, message: 'unsupported workspace action' },
      };
    },
  };
  const { rpc } = await setup(t, { remoteRouter });
  const response = (await rpc('tools/call', inspect('/legacy', { device_id: 'dev-legacy' }))).body;
  assert.equal(response.error?.code, -32602);
  assert.deepEqual(actions, ['inspect']);
});
