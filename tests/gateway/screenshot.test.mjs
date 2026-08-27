import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function post(url, sessionId, body) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    response,
    sessionId: response.headers.get('mcp-session-id') || sessionId,
    json: await response.json(),
  };
}

async function init(url) {
  return post(url, null, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
  });
}

test('machine.screenshot requires trusted screen.capture and returns blob metadata', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-screen-'));
  const imagePath = path.join(dir, 'shot.png');
  await fs.writeFile(imagePath, 'fake-image');
  const screenPolicy = Policy.trusted({
    principal: { id: 'test-screen', kind: 'test' },
    capabilities: ['screen.capture'],
  });
  const fakeCapture = async () => ({
    path: imagePath,
    mime_type: 'image/png',
    bytes: 10,
    sha256: 'a'.repeat(64),
    backend: 'xdg-desktop-portal',
    captured_at: '2026-08-27T10:00:00.000Z',
  });
  const gw = createGateway({
    deviceId: 'dev-screen',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    screenPolicy,
    screenCapture: fakeCapture,
  });
  const { url } = await gw.listen();
  try {
    const initialized = await init(url);
    const shot = await post(url, initialized.sessionId, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'machine.screenshot',
        arguments: { device_id: 'dev-screen' },
      },
    });
    const result = shot.json.result.structuredContent;
    assert.equal(result.device_id, 'dev-screen');
    assert.equal(result.backend, 'xdg-desktop-portal');
    assert.equal(result.file_ref.path, imagePath);
    assert.equal(result.blob_ref.id, `sha256:${'a'.repeat(64)}`);
    assert.equal(result.bytes, 10);
    assert.equal(result.image_included, true);
    assert.equal(shot.json.result.content[1].type, 'image');
    assert.equal(shot.json.result.content[1].data, Buffer.from('fake-image').toString('base64'));
  } finally {
    await gw.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
