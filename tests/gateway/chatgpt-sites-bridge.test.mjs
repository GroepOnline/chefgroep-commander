import assert from 'node:assert/strict';
import test from 'node:test';
import {
  forwardMcpRequest,
  readBridgeConfig,
  SitesBridgeConfigError,
} from '../../integrations/chatgpt-sites-commander/lib/upstream-proxy.mjs';

const env = Object.freeze({
  COMMANDER_UPSTREAM_MCP_URL: 'https://commander.example/mcp',
  COMMANDER_UPSTREAM_AUTHORIZATION: `Bearer ${'x'.repeat(32)}`,
  COMMANDER_BRIDGE_AUTHORIZATION: `Bearer ${'b'.repeat(48)}`,
});

test('Sites bridge configuration fails closed on unsafe endpoints and bearer material', () => {
  assert.deepEqual(readBridgeConfig(env), {
    url: 'https://commander.example/mcp',
    authorization: env.COMMANDER_UPSTREAM_AUTHORIZATION,
    bridgeAuthorization: env.COMMANDER_BRIDGE_AUTHORIZATION,
  });
  for (const bad of [
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'http://commander.example/mcp' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://user:secret@commander.example/mcp' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://commander.example/mcp?token=x' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://commander.example/other' },
    { ...env, COMMANDER_UPSTREAM_AUTHORIZATION: 'Bearer short' },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: undefined },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: '' },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: 'Bearer short' },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: `Basic ${'b'.repeat(48)}` },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: `Bearer ${'b'.repeat(48)}\n` },
    { ...env, COMMANDER_BRIDGE_AUTHORIZATION: env.COMMANDER_UPSTREAM_AUTHORIZATION },
  ]) {
    assert.throws(() => readBridgeConfig(bad), SitesBridgeConfigError);
  }
});

test('Sites bridge authenticates the caller and preserves only MCP transport headers', async () => {
  let observed;
  const request = new Request('https://private-site.example/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      authorization: env.COMMANDER_BRIDGE_AUTHORIZATION,
      cookie: 'session=do-not-forward',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-06-18',
      'mcp-session-id': 'session-1',
      'x-forward-me': 'no',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

  const response = await forwardMcpRequest(request, {
    env,
    fetchImpl: async (url, init) => {
      observed = { url, init };
      return new Response('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n', {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'mcp-session-id': 'session-2',
          'set-cookie': 'never=relay',
          'x-upstream-secret': 'never-relay',
        },
      });
    },
  });

  assert.equal(observed.url, env.COMMANDER_UPSTREAM_MCP_URL);
  assert.equal(observed.init.method, 'POST');
  assert.equal(observed.init.redirect, 'manual');
  assert.equal(observed.init.headers.get('authorization'), env.COMMANDER_UPSTREAM_AUTHORIZATION);
  assert.equal(observed.init.headers.get('cookie'), null);
  assert.equal(observed.init.headers.get('x-forward-me'), null);
  assert.equal(observed.init.headers.get('mcp-session-id'), 'session-1');
  assert.equal(
    new TextDecoder().decode(observed.init.body),
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('mcp-session-id'), 'session-2');
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('x-upstream-secret'), null);
  assert.match(await response.text(), /"result"/);
});

test('Sites bridge hides upstream auth failures and rejects redirects', async () => {
  for (const upstream of [
    new Response('sensitive unauthorized detail', { status: 401 }),
    new Response(null, { status: 302, headers: { location: 'https://evil.example/mcp' } }),
  ]) {
    const response = await forwardMcpRequest(
      new Request('https://private-site.example/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: env.COMMANDER_BRIDGE_AUTHORIZATION,
        },
        body: '{}',
      }),
      { env, fetchImpl: async () => upstream }
    );
    assert.equal(response.status, 502);
    const body = await response.text();
    assert.doesNotMatch(body, /sensitive|evil/);
  }
});

test('Sites bridge rejects unauthenticated callers before reading or contacting upstream', async () => {
  for (const authorization of [
    undefined,
    'Bearer attacker-controlled',
    `Bearer ${'c'.repeat(48)}`,
    env.COMMANDER_UPSTREAM_AUTHORIZATION,
    `Basic ${'b'.repeat(48)}`,
  ]) {
    let reads = 0;
    let calls = 0;
    const headers = new Headers({ cookie: `authorization=${env.COMMANDER_BRIDGE_AUTHORIZATION}` });
    if (authorization !== undefined) headers.set('authorization', authorization);
    const request = new Request('https://private-site.example/mcp', {
      method: 'POST',
      headers,
      body: new ReadableStream(
        {
          pull() {
            reads += 1;
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    });
    const response = await forwardMcpRequest(request, {
      env,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected upstream call');
      },
    });
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /^Bearer /);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(reads, 0);
    assert.equal(calls, 0);
    assert.equal(request.bodyUsed, false);
    await request.body.cancel();
  }
});

test('Sites bridge fails closed without independent secret configuration', async () => {
  for (const bridgeAuthorization of [undefined, '', env.COMMANDER_UPSTREAM_AUTHORIZATION]) {
    let calls = 0;
    const response = await forwardMcpRequest(
      new Request('https://private-site.example/mcp', {
        headers: { authorization: env.COMMANDER_UPSTREAM_AUTHORIZATION },
      }),
      {
        env: { ...env, COMMANDER_BRIDGE_AUTHORIZATION: bridgeAuthorization },
        fetchImpl: async () => {
          calls += 1;
          throw new Error('unexpected upstream call');
        },
      }
    );
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
    assert.deepEqual(await response.json(), { error: 'bridge_not_configured' });
  }
});

test('Sites bridge authenticates GET and DELETE as well as POST', async () => {
  for (const method of ['GET', 'DELETE']) {
    for (const authenticated of [false, true]) {
      let calls = 0;
      const response = await forwardMcpRequest(
        new Request('https://private-site.example/mcp', {
          method,
          headers: authenticated ? { authorization: env.COMMANDER_BRIDGE_AUTHORIZATION } : {},
        }),
        {
          env,
          fetchImpl: async (_url, init) => {
            calls += 1;
            assert.equal(init.method, method);
            assert.equal(init.headers.get('authorization'), env.COMMANDER_UPSTREAM_AUTHORIZATION);
            assert.equal(init.body, undefined);
            return new Response(null, { status: 204 });
          },
        }
      );
      assert.equal(response.status, authenticated ? 204 : 401);
      assert.equal(calls, authenticated ? 1 : 0);
    }
  }
});

test('Sites bridge cancels declared oversized bodies before reading or contacting upstream', async () => {
  for (const [length, status, code] of [
    ['1048577', 413, 'request_too_large'],
    ['-1', 400, 'invalid_content_length'],
    ['not-a-number', 400, 'invalid_content_length'],
    ['1.5', 400, 'invalid_content_length'],
  ]) {
    let reads = 0;
    let cancelled = false;
    let calls = 0;
    const request = new Request('https://private-site.example/mcp', {
      method: 'POST',
      headers: {
        authorization: env.COMMANDER_BRIDGE_AUTHORIZATION,
        'content-length': length,
      },
      body: new ReadableStream(
        {
          pull() {
            reads += 1;
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    });
    const response = await forwardMcpRequest(request, {
      env,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected upstream call');
      },
    });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: code });
    assert.equal(reads, 0);
    assert.equal(cancelled, true);
    assert.equal(calls, 0);
  }
});

test('Sites bridge cancels streaming overflow with absent or misleading Content-Length', async () => {
  for (const length of [undefined, '1', '1048576']) {
    let reads = 0;
    let cancelled = false;
    let calls = 0;
    const headers = new Headers({ authorization: env.COMMANDER_BRIDGE_AUTHORIZATION });
    if (length !== undefined) headers.set('content-length', length);
    const request = new Request('https://private-site.example/mcp', {
      method: 'POST',
      headers,
      body: new ReadableStream(
        {
          pull(controller) {
            reads += 1;
            if (reads <= 2) controller.enqueue(new Uint8Array(512 * 1024));
            else controller.enqueue(new Uint8Array(1));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    });
    request.arrayBuffer = () => {
      throw new Error('unbounded buffering is forbidden');
    };
    const response = await forwardMcpRequest(request, {
      env,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected upstream call');
      },
    });
    assert.equal(response.status, 413);
    assert.equal(reads, 3, 'stop at the first byte over the cap');
    assert.equal(cancelled, true);
    assert.equal(request.body.locked, false);
    assert.equal(calls, 0);
  }
});

test('Sites bridge rejects and cancels a single oversized streaming chunk', async () => {
  let cancelled = false;
  let calls = 0;
  const response = await forwardMcpRequest(
    new Request('https://private-site.example/mcp', {
      method: 'POST',
      headers: { authorization: env.COMMANDER_BRIDGE_AUTHORIZATION },
      body: new ReadableStream(
        {
          pull(controller) {
            controller.enqueue(new Uint8Array(1024 * 1024 + 1));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    }),
    {
      env,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected upstream call');
      },
    }
  );
  assert.equal(response.status, 413);
  assert.equal(cancelled, true);
  assert.equal(calls, 0);
});

test('Sites bridge does not misclassify unrelated body-read RangeErrors as HTTP 413', async () => {
  let calls = 0;
  const request = new Request('https://private-site.example/mcp', {
    method: 'POST',
    headers: { authorization: env.COMMANDER_BRIDGE_AUTHORIZATION },
    body: new ReadableStream(
      {
        pull() {
          throw new RangeError('upstream body stream failed internally');
        },
      },
      { highWaterMark: 0 }
    ),
    duplex: 'half',
  });
  await assert.rejects(
    forwardMcpRequest(request, {
      env,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected upstream call');
      },
    }),
    { name: 'RangeError', message: 'upstream body stream failed internally' }
  );
  assert.equal(calls, 0);
});

test('Sites bridge accepts the exact 1 MiB streaming boundary', async () => {
  let reads = 0;
  let calls = 0;
  const response = await forwardMcpRequest(
    new Request('https://private-site.example/mcp', {
      method: 'POST',
      headers: { authorization: env.COMMANDER_BRIDGE_AUTHORIZATION },
      body: new ReadableStream(
        {
          pull(controller) {
            reads += 1;
            if (reads <= 4) controller.enqueue(new Uint8Array(256 * 1024).fill(reads));
            else controller.close();
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    }),
    {
      env,
      fetchImpl: async (_url, init) => {
        calls += 1;
        assert.equal(init.body.byteLength, 1024 * 1024);
        for (let chunk = 0; chunk < 4; chunk += 1) {
          assert.equal(init.body[chunk * 256 * 1024], chunk + 1);
          assert.equal(init.body[(chunk + 1) * 256 * 1024 - 1], chunk + 1);
        }
        return new Response('{}');
      },
    }
  );
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
});

test('Sites bridge OPTIONS and unsupported methods never contact upstream', async () => {
  for (const [method, status] of [
    ['OPTIONS', 204],
    ['PUT', 405],
  ]) {
    let calls = 0;
    const response = await forwardMcpRequest(
      new Request('https://private-site.example/mcp', {
        method,
      }),
      {
        env,
        fetchImpl: async () => {
          calls += 1;
          throw new Error('unexpected upstream call');
        },
      }
    );
    assert.equal(response.status, status);
    assert.equal(calls, 0);
  }
});
