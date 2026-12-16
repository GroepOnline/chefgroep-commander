import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createGateway,
  mcpImageFits,
  mcpImagePayloadFits,
  MAX_MCP_IMAGE_DATA_CHARS,
  SCREENSHOT_REMOTE_FORWARD_TIMEOUT_MS,
} from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';
import { captureScreen, reconcileScreenshotRetention } from '../../packages/screen/src/index.js';
import { PROTOCOL_ID, SCHEMA_VERSION } from '../../packages/protocol/src/index.js';

async function post(url, sessionId, body, bearerToken = null) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    response,
    sessionId: response.headers.get('mcp-session-id') || sessionId,
    json: await response.json(),
  };
}

async function init(url, bearerToken = null) {
  return post(
    url,
    null,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
    },
    bearerToken
  );
}

async function waitForMissing(filePath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fs.stat(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${filePath} to be removed`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('machine.screenshot requires trusted screen.capture and authenticated gateway access', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-'));
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('gateway'),
  ]);
  await fs.writeFile(imagePath, image);
  const sha256 = crypto.createHash('sha256').update(image).digest('hex');
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  const fakeCapture = async () => ({
    path: imagePath,
    mime_type: 'image/png',
    bytes: image.length,
    sha256,
    backend: 'xdg-desktop-portal',
    captured_at: '2026-08-27T10:00:00.000Z',
  });
  const bearerToken = 'screen-test-token-1234567890';
  const gw = createGateway({
    deviceId: 'dev-screen',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy,
    screenCapture: fakeCapture,
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen' },
        },
      },
      bearerToken
    );
    const result = shot.json.result.structuredContent;
    assert.equal(result.device_id, 'dev-screen');
    assert.equal(result.protocol, PROTOCOL_ID);
    assert.equal(result.schema_version, SCHEMA_VERSION);
    assert.equal(result.backend, 'xdg-desktop-portal');
    assert.equal(result.file_ref.path, imagePath);
    assert.equal(result.blob_ref.id, `sha256:${sha256}`);
    assert.equal(result.bytes, image.length);
    assert.equal(result.image_included, true);
    assert.equal(result.image_omit_reason, undefined);
    assert.equal(shot.json.result.content[1].type, 'image');
    assert.equal(shot.json.result.content[1].data, image.toString('base64'));
    assert.equal(shot.json.result.content[0].text, JSON.stringify(result));
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot fails closed when captured file integrity changes before embedding', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-integrity-'));
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('payload'),
  ]);
  await fs.writeFile(imagePath, image);
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  const fakeCapture = async () => ({
    path: imagePath,
    mime_type: 'image/png',
    bytes: image.length,
    sha256: '0'.repeat(64),
    backend: 'xdg-desktop-portal',
    captured_at: '2026-08-27T10:00:00.000Z',
  });
  const bearerToken = 'screen-integrity-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-integrity',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy,
    screenCapture: fakeCapture,
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-integrity' } },
      },
      bearerToken
    );
    assert.equal(shot.json.error.data.code, 'SCREEN_CAPTURE_INTEGRITY_FAILED');
    await assert.rejects(fs.stat(imagePath), { code: 'ENOENT' });
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot fails closed when capture is enabled without gateway bearer auth', async () => {
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  let called = false;
  const gw = createGateway({
    deviceId: 'dev-screen-noauth',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy,
    screenCapture: async () => {
      called = true;
      throw new Error('must not run');
    },
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-noauth' } },
    });
    assert.equal(shot.json.error.data.code, 'SCREEN_CAPTURE_AUTH_REQUIRED');
    assert.equal(called, false);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot routes an explicit remote device before local screen policy checks', async () => {
  let forwarded = null;
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-remote';
    },
    async forward(deviceId, message) {
      forwarded = { deviceId, message };
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{"remote":true}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: deviceId,
            mime_type: 'image/png',
            bytes: 0,
            sha256: 'a'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T07:00:00.000Z',
            expires_at: '2026-08-28T07:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: '/remote/shot.png',
              expires_at: '2026-08-28T07:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'a'.repeat(64)}`,
              sha256: 'a'.repeat(64),
              bytes: 0,
            },
            image_included: false,
          },
          isError: false,
        },
      };
    },
  };
  const bearerToken = 'screen-remote-route-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    bearerToken,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-remote' } },
      },
      bearerToken
    );
    assert.equal(shot.json.result.structuredContent.device_id, 'dev-screen-remote');
    assert.equal(shot.json.result.structuredContent.protocol, PROTOCOL_ID);
    assert.equal(forwarded.deviceId, 'dev-screen-remote');
    assert.equal(forwarded.message.params.name, 'machine.screenshot');
  } finally {
    await gw.close();
  }
});

test('machine.screenshot rejects unauthenticated remote forward when capture auth is required (AE2)', async () => {
  let forwardCalled = false;
  const hasCalls = [];
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      hasCalls.push(deviceId);
      return deviceId === 'dev-screen-remote-noauth';
    },
    async forward(deviceId, message) {
      forwardCalled = true;
      return { jsonrpc: '2.0', id: message.id, result: { content: [], isError: false } };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote-noauth' },
      },
    });
    assert.equal(shot.json.error.code, -32007);
    assert.equal(shot.json.error.data.code, 'SCREEN_CAPTURE_AUTH_REQUIRED');
    assert.equal(forwardCalled, false);
    // ADR-0016: the caller is authenticated before the route lookup.
    assert.deepEqual(hasCalls, []);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot authenticates the caller before route lookup: anonymous callers cannot enumerate devices', async () => {
  const hasCalls = [];
  let forwardCalled = false;
  let captureCalled = false;
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      hasCalls.push(deviceId);
      return deviceId === 'dev-screen-remote-known';
    },
    async forward(deviceId, message) {
      forwardCalled = true;
      return { jsonrpc: '2.0', id: message.id, result: { content: [], isError: false } };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenPolicy,
    screenCapture: async () => {
      captureCalled = true;
      throw new Error('must not run');
    },
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    for (const device_id of ['dev-screen-remote-known', 'dev-screen-remote-missing']) {
      const shot = await post(url, initialized.sessionId, {
        jsonrpc: '2.0',
        id: 53,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id } },
      });
      assert.equal(shot.json.error.code, -32007, device_id);
      assert.equal(shot.json.error.data.code, 'SCREEN_CAPTURE_AUTH_REQUIRED', device_id);
      assert.equal(
        shot.json.error.message,
        'screen capture requires gateway bearer authentication'
      );
    }
    assert.deepEqual(hasCalls, []);
    assert.equal(forwardCalled, false);
    assert.equal(captureCalled, false);
    // Other tools keep UNKNOWN_DEVICE ahead of the hop gate; their forward still refuses.
    const run = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 54,
      method: 'tools/call',
      params: {
        name: 'machine.run',
        arguments: { device_id: 'dev-screen-remote-missing', command: 'true' },
      },
    });
    assert.equal(run.json.error.data.code, 'UNKNOWN_DEVICE');
    const runKnown = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 55,
      method: 'tools/call',
      params: {
        name: 'machine.run',
        arguments: { device_id: 'dev-screen-remote-known', command: 'true' },
      },
    });
    assert.equal(runKnown.json.error.data.code, 'GATEWAY_AUTH_REQUIRED');
    assert.equal(forwardCalled, false);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot returns UNKNOWN_DEVICE for an authenticated caller without capturing or forwarding', async () => {
  const hasCalls = [];
  let forwardCalled = false;
  let captureCalled = false;
  let measureCalled = false;
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      hasCalls.push(deviceId);
      return deviceId === 'dev-screen-remote-known';
    },
    routeFor(deviceId) {
      return deviceId === 'dev-screen-remote-known' ? 'https://remote.example' : null;
    },
    async forward(deviceId, message) {
      forwardCalled = true;
      return { jsonrpc: '2.0', id: message.id, result: { content: [], isError: false } };
    },
  };
  const bearerToken = 'screen-unknown-device-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    bearerToken,
    screenPolicy,
    screenCapture: async () => {
      captureCalled = true;
      throw new Error('must not run');
    },
    measureScreenshots: async () => {
      measureCalled = true;
      return { files: 0, bytes: 0 };
    },
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 56,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen-remote-missing' },
        },
      },
      bearerToken
    );
    assert.equal(shot.response.status, 200);
    assert.equal(shot.json.error.code, -32001);
    assert.equal(shot.json.error.data.code, 'UNKNOWN_DEVICE');
    assert.deepEqual(hasCalls, ['dev-screen-remote-missing']);
    assert.equal(forwardCalled, false);
    assert.equal(captureCalled, false);
    assert.equal(measureCalled, false);
    assert.equal(JSON.stringify(shot.json).includes('image'), false);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot forwards remote device with bearer and no local screenPolicy (AE3)', async () => {
  let forwarded = null;
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-remote-bearer';
    },
    async forward(deviceId, message, options) {
      forwarded = { deviceId, message, options };
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: deviceId,
            mime_type: 'image/png',
            bytes: 0,
            sha256: 'b'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T08:00:00.000Z',
            expires_at: '2026-08-28T08:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: '/remote/bearer.png',
              expires_at: '2026-08-28T08:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'b'.repeat(64)}`,
              sha256: 'b'.repeat(64),
              bytes: 0,
            },
            image_included: false,
          },
          isError: false,
        },
      };
    },
  };
  const bearerToken = 'screen-remote-bearer-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    bearerToken,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 51,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen-remote-bearer' },
        },
      },
      bearerToken
    );
    assert.equal(shot.json.result.structuredContent.device_id, 'dev-screen-remote-bearer');
    assert.equal(forwarded.deviceId, 'dev-screen-remote-bearer');
    assert.equal(forwarded.message.params.name, 'machine.screenshot');
    assert.equal(forwarded.options.timeoutMs, SCREENSHOT_REMOTE_FORWARD_TIMEOUT_MS);
    assert.equal(SCREENSHOT_REMOTE_FORWARD_TIMEOUT_MS >= 40_000, true);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot forwards remote device without bearer when screenRequireAuth is false', async () => {
  let forwarded = null;
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-remote-open';
    },
    async forward(deviceId, message) {
      forwarded = { deviceId, message };
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: deviceId,
            mime_type: 'image/png',
            bytes: 0,
            sha256: 'c'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T09:00:00.000Z',
            expires_at: '2026-08-28T09:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: '/remote/open.png',
              expires_at: '2026-08-28T09:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'c'.repeat(64)}`,
              sha256: 'c'.repeat(64),
              bytes: 0,
            },
            image_included: false,
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 52,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote-open' },
      },
    });
    assert.equal(shot.json.result.structuredContent.device_id, 'dev-screen-remote-open');
    assert.equal(forwarded.deviceId, 'dev-screen-remote-open');
  } finally {
    await gw.close();
  }
});

test('machine.screenshot consumes capture rate limit and live file budget', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-budget-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('budget'),
  ]);
  const imagePath = path.join(dir, 'shot.png');
  await fs.writeFile(imagePath, image);
  const sha256 = crypto.createHash('sha256').update(image).digest('hex');
  const bearerToken = 'screen-budget-token-1234567890';
  const ratePolicy = Policy.trusted({
    principal: { id: 'test-screen-rate', kind: 'test' },
    capabilities: ['screen.capture'],
    rateLimits: { screenPerMinute: 1 },
  });
  const rateGw = createGateway({
    deviceId: 'dev-screen-rate',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: ratePolicy,
    screenCapture: async () => ({
      path: imagePath,
      mime_type: 'image/png',
      bytes: image.length,
      sha256,
      backend: 'xdg-desktop-portal',
      captured_at: '2026-08-27T10:00:00.000Z',
    }),
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const rateUrl = (await rateGw.listen()).url;
  try {
    const initialized = await init(rateUrl, bearerToken);
    const first = await post(
      rateUrl,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen-rate', include_image: false },
        },
      },
      bearerToken
    );
    assert.equal(first.json.result.structuredContent.device_id, 'dev-screen-rate');
    const second = await post(
      rateUrl,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-rate' } },
      },
      bearerToken
    );
    assert.equal(second.json.error.data.code, 'POLICY_DENIED');
    assert.match(second.json.error.message, /screen capture rate limit/);
  } finally {
    await rateGw.close();
  }

  const full = path.join(dir, 'screen-1-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
  await fs.writeFile(full, image);
  let captureCalled = false;
  const diskPolicy = Policy.trusted({
    principal: { id: 'test-screen-disk', kind: 'test' },
    capabilities: ['screen.capture'],
    budgets: { captureFiles: 1 },
  });
  const diskGw = createGateway({
    deviceId: 'dev-screen-disk',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: diskPolicy,
    screenOutputDir: dir,
    screenCapture: async () => {
      captureCalled = true;
      throw new Error('must not capture when file budget is exhausted');
    },
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const diskUrl = (await diskGw.listen()).url;
  try {
    const initialized = await init(diskUrl, bearerToken);
    const denied = await post(
      diskUrl,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-disk' } },
      },
      bearerToken
    );
    assert.equal(denied.json.error.data.code, 'POLICY_DENIED');
    assert.match(denied.json.error.message, /capture file budget/);
    assert.equal(captureCalled, false);
  } finally {
    await diskGw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot enforces disk budget in the default managed output directory', async () => {
  const stateHome = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-default-budget-'));
  const screenDir = path.join(stateHome, 'chefgroep-commander', 'screens');
  await fs.mkdir(screenDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await fs.chmod(screenDir, 0o700);
  const existing = path.join(screenDir, 'screen-1-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
  await fs.writeFile(existing, Buffer.from('budget'));
  let captureCalled = false;
  const gw = createGateway({
    deviceId: 'dev-screen-default-budget',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: Policy.trusted({
      principal: { id: 'test-screen-default-disk', kind: 'test' },
      capabilities: ['screen.capture'],
      budgets: { captureFiles: 1 },
    }),
    screenEnvironment: { ...process.env, XDG_STATE_HOME: stateHome },
    screenCapture: async () => {
      captureCalled = true;
      throw new Error('must not capture when default-directory file budget is exhausted');
    },
    bearerToken: 'screen-default-budget-token-123456',
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, 'screen-default-budget-token-123456');
    const denied = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen-default-budget' },
        },
      },
      'screen-default-budget-token-123456'
    );
    assert.equal(denied.json.error.data.code, 'POLICY_DENIED');
    assert.match(denied.json.error.message, /capture file budget/);
    assert.equal(captureCalled, false);
  } finally {
    await gw.close();
    await fs.rm(stateHome, { recursive: true, force: true });
  }
});

test('gateway listen deletes expired screenshots and keeps live ones for TTL re-arm', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-rearm-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('rearm'),
  ]);
  const expired = path.join(dir, 'screen-1-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
  const live = path.join(dir, 'screen-2-11111111-2222-3333-4444-555555555555.png');
  await fs.writeFile(expired, png);
  await fs.writeFile(live, png);
  const now = Date.now();
  await fs.utimes(expired, new Date(now - 120_000), new Date(now - 120_000));
  await fs.utimes(live, new Date(now - 10_000), new Date(now - 10_000));
  const gw = createGateway({
    deviceId: 'dev-screen-rearm',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: Policy.trusted({
      principal: { id: 'test-screen-rearm', kind: 'test' },
      capabilities: ['screen.capture'],
    }),
    screenOutputDir: dir,
    screenCapture: async () => {
      throw new Error('listen reconcile must not capture');
    },
    bearerToken: 'screen-rearm-token-1234567890',
    screenRetentionMs: 60_000,
  });
  try {
    await gw.listen();
    await assert.rejects(fs.stat(expired), { code: 'ENOENT' });
    assert.equal((await fs.stat(live)).isFile(), true);
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('gateway listen still serves healthz when screenshot retention reconcile fails', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-open-'));
  if (process.platform !== 'win32') {
    await fs.chmod(dir, 0o755);
    await assert.rejects(reconcileScreenshotRetention(dir, { olderThanMs: 60_000 }), {
      code: 'INSECURE_OUTPUT_DIR',
    });
  }
  const gw = createGateway({
    deviceId: 'dev-screen-open-dir',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: Policy.trusted({
      principal: { id: 'test-screen-open', kind: 'test' },
      capabilities: ['screen.capture'],
    }),
    screenOutputDir: dir,
    screenCapture: async () => {
      throw new Error('must not capture during listen');
    },
    bearerToken: 'screen-open-dir-token-123456',
    screenRetentionMs: 60_000,
  });
  try {
    const { healthUrl } = await gw.listen();
    const health = await fetch(healthUrl);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('fake X11 printf fixture writes PNG magic bytes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fake-x11-bytes-'));
  const marker = path.join(dir, 'x11-called');
  const helper = await executable(
    dir,
    'fake-x11',
    `touch "${marker}"; printf '\\211PNG\\r\\n\\032\\nX11' > "$2"`
  );
  const output = path.join(dir, 'shot.png');
  try {
    const result = spawnSync(helper, ['-f', output], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      [...(await fs.readFile(output)).subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function trustedPolicy(id) {
  return Policy.trusted({ principal: { id, kind: 'test' }, capabilities: ['screen.capture'] });
}

async function executable(dir, name, body) {
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  return file;
}

test('mcpImageFits uses encoded base64 length, not raw PNG bytes', () => {
  assert.equal(mcpImageFits(6_291_456), true);
  assert.equal(mcpImageFits(6_291_457), false);
  assert.equal(6_291_457 < MAX_MCP_IMAGE_DATA_CHARS, true);
  assert.equal(4 * Math.ceil(6_291_457 / 3) > MAX_MCP_IMAGE_DATA_CHARS, true);
});

test('mcpImagePayloadFits sums UTF-8 bytes across image blocks', () => {
  const halfPlus = Math.floor(MAX_MCP_IMAGE_DATA_CHARS / 2) + 1;
  const underEach = 'A'.repeat(halfPlus);
  assert.equal(underEach.length < MAX_MCP_IMAGE_DATA_CHARS, true);
  assert.equal(
    mcpImagePayloadFits([
      { type: 'text', text: '{}' },
      { type: 'image', mimeType: 'image/png', data: underEach },
    ]),
    true
  );
  assert.equal(
    mcpImagePayloadFits([
      { type: 'image', mimeType: 'image/png', data: underEach },
      { type: 'image', mimeType: 'image/png', data: underEach },
    ]),
    false
  );
  const fourByteChar = '😀';
  const utf8Heavy = fourByteChar.repeat(2_097_153);
  assert.equal(utf8Heavy.length < MAX_MCP_IMAGE_DATA_CHARS, true);
  assert.equal(Buffer.byteLength(utf8Heavy, 'utf8') > MAX_MCP_IMAGE_DATA_CHARS, true);
  assert.equal(
    mcpImagePayloadFits([{ type: 'image', mimeType: 'image/png', data: utf8Heavy }]),
    false
  );
  assert.equal(mcpImagePayloadFits([]), true);
  assert.equal(mcpImagePayloadFits(null), true);
});

test('machine.screenshot omits image when encoded size exceeds 8 MiB', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-cap-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('small'),
  ]);
  await fs.writeFile(imagePath, image);
  const sha256 = crypto.createHash('sha256').update(image).digest('hex');
  const claimedBytes = 6_291_457;
  const bearerToken = 'screen-encoded-cap-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-cap',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-cap'),
    screenCapture: async () => ({
      path: imagePath,
      mime_type: 'image/png',
      bytes: claimedBytes,
      sha256,
      backend: 'xdg-desktop-portal',
      captured_at: '2026-08-28T10:00:00.000Z',
    }),
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-cap' } },
      },
      bearerToken
    );
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'encoded_size_cap');
    assert.equal(result.file_ref.path, imagePath);
    assert.equal(
      shot.json.result.content.some((item) => item.type === 'image'),
      false
    );
    assert.equal(shot.json.result.content[0].text, JSON.stringify(result));
    assert.equal((await fs.stat(imagePath)).isFile(), true);
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot include_image false omits without measuring size', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-declined-'));
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('declined'),
  ]);
  await fs.writeFile(imagePath, image);
  const sha256 = crypto.createHash('sha256').update(image).digest('hex');
  const bearerToken = 'screen-declined-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-declined',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-declined'),
    screenCapture: async () => ({
      path: imagePath,
      mime_type: 'image/png',
      bytes: image.length,
      sha256,
      backend: 'xdg-desktop-portal',
      captured_at: '2026-08-28T10:00:00.000Z',
    }),
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-screen-declined', include_image: false },
        },
      },
      bearerToken
    );
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'caller_declined');
    assert.equal(result.file_ref.path, imagePath);
    assert.equal(
      shot.json.result.content.some((item) => item.type === 'image'),
      false
    );
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot RPC errors never include helper secrets or fs paths', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-secret-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const secret = 'leak-token-CHE202-portal-secret';
  const portal = await executable(
    dir,
    'fake-gjs',
    `printf '%s\\n' '{"ok":false,"code":"PORTAL_DENIED","message":"${secret}","uri":"file:///${secret}","outputPath":"/${secret}"}'; printf '${secret}' >&2`
  );
  const marker = path.join(dir, 'x11-called');
  const x11 = await executable(
    dir,
    'fake-x11',
    `touch "${marker}"; printf '\\211PNG\\r\\n\\032\\nX11' > "$2"`
  );
  const bearerToken = 'screen-secret-token-1234567890';
  const gw = createGateway({
    deviceId: 'dev-screen-secret',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-secret'),
    screenOutputDir: dir,
    screenCapture: (opts) =>
      captureScreen({
        ...opts,
        filename: 'consent.png',
        backend: 'auto',
        gjsBinary: portal,
        x11Binary: x11,
        env: {
          ...process.env,
          XDG_SESSION_TYPE: 'wayland',
          DISPLAY: ':99',
          WAYLAND_DISPLAY: 'wayland-0',
        },
      }),
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-secret' } },
      },
      bearerToken
    );
    const body = JSON.stringify(shot.json);
    assert.equal(shot.json.error.code, -32006);
    assert.equal(shot.json.error.data.code, 'PORTAL_DENIED');
    assert.equal(body.includes(secret), false);
    await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('machine.screenshot maps missing capture path to -32006 without leaking it', async () => {
  const secretPath = '/home/secret-user-CHE202/missing-shot.png';
  const bearerToken = 'screen-missing-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-missing',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-missing'),
    screenCapture: async () => ({
      path: secretPath,
      mime_type: 'image/png',
      bytes: 32,
      sha256: 'd'.repeat(64),
      backend: 'xdg-desktop-portal',
      captured_at: '2026-08-28T10:00:00.000Z',
    }),
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-missing' } },
      },
      bearerToken
    );
    assert.equal(shot.json.error.code, -32006);
    assert.notEqual(shot.json.error.code, -32603);
    assert.equal(JSON.stringify(shot.json).includes(secretPath), false);
    assert.equal(JSON.stringify(shot.json).includes('secret-user-CHE202'), false);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot maps measure failures to -32006 without Node err.message', async () => {
  const secretPath = '/var/secret-measure-CHE202/screens';
  const bearerToken = 'screen-measure-token-123456';
  const gw = createGateway({
    deviceId: 'dev-screen-measure',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-measure'),
    screenOutputDir: '/tmp',
    measureScreenshots: async () => {
      throw new Error(`ENOENT: no such file or directory, scandir '${secretPath}'`);
    },
    screenCapture: async () => {
      throw new Error('must not capture');
    },
    bearerToken,
    screenRetentionMs: 60_000,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(
      url,
      initialized.sessionId,
      {
        jsonrpc: '2.0',
        id: 24,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-measure' } },
      },
      bearerToken
    );
    assert.equal(shot.json.error.code, -32006);
    assert.equal(JSON.stringify(shot.json).includes(secretPath), false);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot omits when summed image UTF-8 payload exceeds cap', async () => {
  const halfPlus = Math.floor(MAX_MCP_IMAGE_DATA_CHARS / 2) + 1;
  const block = 'B'.repeat(halfPlus);
  assert.equal(block.length < MAX_MCP_IMAGE_DATA_CHARS, true);
  const remotePath = '/var/lib/chefgroep-commander/screens/summed.png';
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-summed';
    },
    async forward(deviceId, message) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [
            { type: 'text', text: '{}' },
            { type: 'image', mimeType: 'image/png', data: block },
            { type: 'image', mimeType: 'image/png', data: block },
          ],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: deviceId,
            mime_type: 'image/png',
            bytes: 1024,
            sha256: 'f'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T08:00:00.000Z',
            expires_at: '2026-08-28T08:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: remotePath,
              expires_at: '2026-08-28T08:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'f'.repeat(64)}`,
              sha256: 'f'.repeat(64),
              bytes: 1024,
            },
            image_included: true,
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 29,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-summed' } },
    });
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'encoded_size_cap');
    assert.equal(result.file_ref.path, remotePath);
    assert.equal(
      shot.json.result.content.some((item) => item.type === 'image'),
      false
    );
  } finally {
    await gw.close();
  }
});

test('machine.screenshot omits claimed-oversize payload even without an image block', async () => {
  const remotePath = '/var/lib/chefgroep-commander/screens/claimed.png';
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-claimed';
    },
    async forward(_deviceId, message) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: 'dev-screen-claimed',
            mime_type: 'image/png',
            bytes: 6_291_457,
            sha256: 'c'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T08:00:00.000Z',
            expires_at: '2026-08-28T08:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: remotePath,
              expires_at: '2026-08-28T08:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'c'.repeat(64)}`,
              sha256: 'c'.repeat(64),
              bytes: 6_291_457,
            },
            image_included: true,
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-claimed' } },
    });
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'encoded_size_cap');
    assert.equal(result.file_ref.path, remotePath);
    assert.equal(
      shot.json.result.content.some((item) => item.type === 'image'),
      false
    );
  } finally {
    await gw.close();
  }
});

test('machine.screenshot keeps caller_declined when include_image is false on claimed oversize', async () => {
  const remotePath = '/var/lib/chefgroep-commander/screens/declined.png';
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-declined';
    },
    async forward(_deviceId, message) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: 'dev-screen-declined',
            mime_type: 'image/png',
            bytes: 6_291_457,
            sha256: 'd'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T08:00:00.000Z',
            expires_at: '2026-08-28T08:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: remotePath,
              expires_at: '2026-08-28T08:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'d'.repeat(64)}`,
              sha256: 'd'.repeat(64),
              bytes: 6_291_457,
            },
            image_included: false,
            image_omit_reason: 'caller_declined',
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-declined', include_image: false },
      },
    });
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'caller_declined');
    assert.equal(result.file_ref.path, remotePath);
  } finally {
    await gw.close();
  }
});

test('machine.screenshot preserves a forwarded caller_declined omit on claimed oversize', async () => {
  const remotePath = '/var/lib/chefgroep-commander/screens/predeclined.png';
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-predeclined';
    },
    async forward(_deviceId, message) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{}' }],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: 'dev-screen-predeclined',
            mime_type: 'image/png',
            bytes: 6_291_457,
            sha256: 'e'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T08:00:00.000Z',
            expires_at: '2026-08-28T08:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: remotePath,
              expires_at: '2026-08-28T08:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'e'.repeat(64)}`,
              sha256: 'e'.repeat(64),
              bytes: 6_291_457,
            },
            image_included: false,
            image_omit_reason: 'caller_declined',
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 33,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-predeclined' } },
    });
    const result = shot.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'caller_declined');
    assert.equal(result.file_ref.path, remotePath);
    assert.equal(
      shot.json.result.content.some((item) => item.type === 'image'),
      false
    );
  } finally {
    await gw.close();
  }
});

test('machine.screenshot sanitizes forwarded JSON-RPC errors and oversize images', async () => {
  const secret = 'forwarded-redaction-sentinel';
  const oversize = 'A'.repeat(MAX_MCP_IMAGE_DATA_CHARS + 1);
  const remotePath = '/var/lib/chefgroep-commander/screens/kept.png';
  const remoteRouter = {
    size: 1,
    has(deviceId) {
      return deviceId === 'dev-screen-remote';
    },
    async forward(_deviceId, message) {
      const mode = message.params?.arguments?.mode;
      if (mode === 'rpc-32603') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32603,
            message: `fs.stat ${secret}`,
            data: { details: { stderr: secret, outputPath: secret } },
          },
        };
      }
      if (mode === 'rpc-32006') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32006,
            message: secret,
            data: {
              code: 'PORTAL_DENIED',
              details: { outputPath: secret, uri: secret, backend: secret },
            },
          },
        };
      }
      if (mode === 'hop-denied') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: { isError: true, content: [], _meta: { 'mcp/www_authenticate': [secret] } },
        };
      }
      if (mode === 'invalid-result') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{ type: 'text', text: secret }],
            structuredContent: { device_id: 'dev-screen-remote', remote: secret },
            isError: false,
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [
            { type: 'text', text: '{}' },
            { type: 'image', mimeType: 'image/png', data: oversize },
          ],
          structuredContent: {
            protocol: PROTOCOL_ID,
            schema_version: SCHEMA_VERSION,
            device_id: 'dev-screen-remote',
            mime_type: 'image/png',
            bytes: 6_291_457,
            sha256: 'e'.repeat(64),
            backend: 'remote-test',
            captured_at: '2026-08-28T07:00:00.000Z',
            expires_at: '2026-08-28T07:15:00.000Z',
            file_ref: {
              kind: 'local-path',
              path: remotePath,
              expires_at: '2026-08-28T07:15:00.000Z',
            },
            blob_ref: {
              kind: 'sha256',
              id: `sha256:${'e'.repeat(64)}`,
              sha256: 'e'.repeat(64),
              bytes: 6_291_457,
            },
            image_included: true,
          },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const dumped = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote', mode: 'rpc-32603' },
      },
    });
    assert.equal(dumped.json.error.code, -32006);
    assert.equal(JSON.stringify(dumped.json).includes(secret), false);

    const portal = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 26,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote', mode: 'rpc-32006' },
      },
    });
    assert.equal(portal.json.error.code, -32006);
    assert.equal(portal.json.error.data.code, 'PORTAL_DENIED');
    assert.equal(portal.json.error.data.details, undefined);
    assert.equal(JSON.stringify(portal.json).includes(secret), false);

    const denied = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 29,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote', mode: 'hop-denied' },
      },
    });
    assert.equal(denied.json.error.code, -32002);
    assert.deepEqual(denied.json.error.data, { code: 'REMOTE_DEVICE_UNAVAILABLE' });
    assert.equal(JSON.stringify(denied.json).includes(secret), false);

    const invalid = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 27,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen-remote', mode: 'invalid-result' },
      },
    });
    assert.equal(invalid.json.error.code, -32006);
    assert.equal(invalid.json.error.data.code, 'SCREEN_CAPTURE_FAILED');
    assert.equal(JSON.stringify(invalid.json).includes(secret), false);

    const oversized = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 28,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-remote' } },
    });
    const result = oversized.json.result.structuredContent;
    assert.equal(result.image_included, false);
    assert.equal(result.image_omit_reason, 'encoded_size_cap');
    assert.equal(result.file_ref.path, remotePath);
    assert.equal(
      oversized.json.result.content.some((item) => item.type === 'image'),
      false
    );
  } finally {
    await gw.close();
  }
});

test('gateway listen re-arm unlinks a managed screenshot when remaining TTL elapses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-timer-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('ttl'),
  ]);
  const live = path.join(dir, 'screen-9-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
  await fs.writeFile(live, png);
  const now = Date.now();
  const remainingMs = 250;
  await fs.utimes(
    live,
    new Date(now - (60_000 - remainingMs)),
    new Date(now - (60_000 - remainingMs))
  );
  const gw = createGateway({
    deviceId: 'dev-screen-timer',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy: trustedPolicy('test-screen-timer'),
    screenOutputDir: dir,
    screenCapture: async () => {
      throw new Error('listen re-arm must not capture');
    },
    bearerToken: 'screen-timer-token-1234567890',
    screenRetentionMs: 60_000,
  });
  try {
    await gw.listen();
    await waitForMissing(live, remainingMs + 5000);
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
