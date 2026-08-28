import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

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
  return post(url, null, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
  }, bearerToken);
}

test('machine.screenshot requires trusted screen.capture and authenticated gateway access', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-'));
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('gateway')]);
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
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen' },
      },
    }, bearerToken);
    const result = shot.json.result.structuredContent;
    assert.equal(result.device_id, 'dev-screen');
    assert.equal(result.backend, 'xdg-desktop-portal');
    assert.equal(result.file_ref.path, imagePath);
    assert.equal(result.blob_ref.id, `sha256:${sha256}`);
    assert.equal(result.bytes, image.length);
    assert.equal(result.image_included, true);
    assert.equal(shot.json.result.content[1].type, 'image');
    assert.equal(shot.json.result.content[1].data, image.toString('base64'));
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('machine.screenshot fails closed when captured file integrity changes before embedding', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-integrity-'));
  const imagePath = path.join(dir, 'shot.png');
  const image = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('payload')]);
  await fs.writeFile(imagePath, image);
  const screenPolicy = Policy.trusted({ principal: { id: 'test-screen', kind: 'test' }, capabilities: ['screen.capture'] });
  const fakeCapture = async () => ({
    path: imagePath,
    mime_type: 'image/png',
    bytes: image.length,
    sha256: '0'.repeat(64),
    backend: 'xdg-desktop-portal',
    captured_at: '2026-08-27T10:00:00.000Z',
  });
  const bearerToken = 'screen-integrity-token-123456';
  const gw = createGateway({ deviceId: 'dev-screen-integrity', cwd: os.tmpdir(), host: '127.0.0.1', screenPolicy, screenCapture: fakeCapture, bearerToken, screenRetentionMs: 60_000 });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url, bearerToken);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-integrity' } },
    }, bearerToken);
    assert.equal(shot.json.error.data.code, 'SCREEN_CAPTURE_INTEGRITY_FAILED');
    await assert.rejects(fs.stat(imagePath), { code: 'ENOENT' });
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('machine.screenshot fails closed when capture is enabled without gateway bearer auth', async () => {
  const screenPolicy = Policy.trusted({ principal: { id: 'test-screen', kind: 'test' }, capabilities: ['screen.capture'] });
  let called = false;
  const gw = createGateway({
    deviceId: 'dev-screen-noauth', cwd: os.tmpdir(), host: '127.0.0.1', screenPolicy,
    screenCapture: async () => { called = true; throw new Error('must not run'); },
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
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
    has(deviceId) { return deviceId === 'dev-screen-remote'; },
    async forward(deviceId, message) {
      forwarded = { deviceId, message };
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: '{"remote":true}' }],
          structuredContent: { device_id: deviceId, remote: true },
          isError: false,
        },
      };
    },
  };
  const gw = createGateway({
    deviceId: 'dev-screen-local', cwd: os.tmpdir(), host: '127.0.0.1', remoteRouter,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev-screen-remote' } },
    });
    assert.equal(shot.json.result.structuredContent.remote, true);
    assert.equal(forwarded.deviceId, 'dev-screen-remote');
    assert.equal(forwarded.message.params.name, 'machine.screenshot');
  } finally {
    await gw.close();
  }
});
