import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function rpc(url, message, { sessionId, bearer } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message) });
  return {
    status: response.status,
    sessionId: response.headers.get('mcp-session-id'),
    body: await response.json(),
  };
}

function initialize(id = 1) {
  return {
    jsonrpc: '2.0', id, method: 'initialize',
    params: {
      protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'codeql-boundary-test', version: '1' },
    },
  };
}

function machineRun(deviceId, args, id = 2) {
  return {
    jsonrpc: '2.0', id, method: 'tools/call',
    params: {
      name: 'machine.run',
      arguments: { device_id: deviceId, session_id: 'codeql-boundary', ...args },
    },
  };
}

async function withGateway(options, check) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-codeql-boundary-'));
  const gateway = createGateway({ cwd, allowedDirectories: [cwd], ...options });
  try {
    const { url } = await gateway.listen();
    await check({ url, cwd });
  } finally {
    await gateway.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('CodeQL #4: caller-supplied principal and capabilities cannot authorize shell strings', async () => {
  await withGateway({ deviceId: 'codeql-no-shell' }, async ({ url, cwd }) => {
    const session = await rpc(url, initialize());
    assert.equal(session.status, 200);
    const marker = path.join(cwd, 'unauthorized-shell-marker');
    const result = await rpc(url, machineRun('codeql-no-shell', {
      execution_mode: 'shell',
      command: `echo injected > "${marker}"`,
      principal: { id: 'forged-operator', kind: 'oauth' },
      capabilities: ['process.shell', 'process.exec:trusted'],
      policy: { class: 'trusted', capabilities: ['process.shell'] },
    }), { sessionId: session.sessionId });
    assert.equal(result.body.error?.data?.code, 'POLICY_DENIED');
    await assert.rejects(fs.access(marker), { code: 'ENOENT' });
  });
});

test('CodeQL #4: process.shell alone cannot launch without process.exec', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-codeql-no-exec-'));
  const policy = new Policy({
    class: 'sandboxed',
    allowedDirectories: [cwd],
    capabilities: [`fs.read:${cwd}`, 'process.shell'],
  });
  try {
    const gateway = createGateway({ deviceId: 'codeql-no-exec', cwd, taskPolicy: policy });
    try {
      const { url } = await gateway.listen();
      const session = await rpc(url, initialize());
      const marker = path.join(cwd, 'unauthorized-exec-marker');
      const result = await rpc(url, machineRun('codeql-no-exec', {
        execution_mode: 'shell', command: `echo injected > "${marker}"`,
      }), { sessionId: session.sessionId });
      assert.equal(result.body.error?.data?.code, 'POLICY_DENIED');
      await assert.rejects(fs.access(marker), { code: 'ENOENT' });
    } finally {
      await gateway.close();
    }
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('CodeQL #4: a configured bearer prevents unauthenticated execution; sandboxed argv denies without an enforcing backend', async () => {
  const bearer = 'codeql-229-test-bearer';
  await withGateway({ deviceId: 'codeql-bearer', bearerToken: bearer }, async ({ url, cwd }) => {
    const marker = path.join(cwd, 'unauthorized-auth-marker');
    const notAuthenticated = await rpc(url, initialize());
    assert.equal(notAuthenticated.status, 401);
    const unauthorizedRun = await rpc(url, machineRun('codeql-bearer', {
      executable: process.execPath,
      argv: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'bad')`],
    }));
    assert.equal(unauthorizedRun.status, 401);
    await assert.rejects(fs.access(marker), { code: 'ENOENT' });

    const authenticated = await rpc(url, initialize(), { bearer });
    assert.equal(authenticated.status, 200);
    const authorizedRun = await rpc(url, machineRun('codeql-bearer', {
      execution_mode: 'exec',
      executable: process.execPath,
      argv: ['-e', "process.stdout.write('typed-authorized')"],
    }), { bearer, sessionId: authenticated.sessionId });
    assert.equal(authorizedRun.body.error?.data?.code, 'POLICY_DENIED');
    assert.match(
      authorizedRun.body.error?.message ?? '',
      /cannot install the sandboxed filesystem\/network restrictions/
    );
    await assert.rejects(fs.access(marker), { code: 'ENOENT' });
  });
});

test('CodeQL #4: ambient typed argv executes only under the explicit trusted policy class', async () => {
  const bearer = 'codeql-229-trusted-bearer';
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-codeql-trusted-'));
  try {
    const gateway = createGateway({
      deviceId: 'codeql-trusted',
      cwd,
      allowedDirectories: [cwd],
      bearerToken: bearer,
      taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
    });
    try {
      const { url } = await gateway.listen();
      const authenticated = await rpc(url, initialize(), { bearer });
      assert.equal(authenticated.status, 200);
      const authorizedRun = await rpc(url, machineRun('codeql-trusted', {
        execution_mode: 'exec',
        executable: process.execPath,
        argv: ['-e', "process.stdout.write('typed-authorized')"],
      }), { bearer, sessionId: authenticated.sessionId });
      assert.equal(authorizedRun.body.result?.structuredContent?.stdout, 'typed-authorized');
      assert.equal(authorizedRun.body.result?._meta?.execution_mode, 'argv');
    } finally {
      await gateway.close();
    }
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
