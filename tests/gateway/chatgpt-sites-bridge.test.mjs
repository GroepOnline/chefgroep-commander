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
});

test('Sites bridge configuration fails closed on unsafe endpoints and bearer material', () => {
  assert.deepEqual(readBridgeConfig(env), {
    url: 'https://commander.example/mcp',
    authorization: env.COMMANDER_UPSTREAM_AUTHORIZATION,
  });
  for (const bad of [
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'http://commander.example/mcp' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://user:secret@commander.example/mcp' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://commander.example/mcp?token=x' },
    { ...env, COMMANDER_UPSTREAM_MCP_URL: 'https://commander.example/other' },
    { ...env, COMMANDER_UPSTREAM_AUTHORIZATION: 'Bearer short' },
  ]) {
    assert.throws(() => readBridgeConfig(bad), SitesBridgeConfigError);
  }
});

test('Sites bridge replaces client credentials and preserves only MCP transport headers', async () => {
  let observed;
  const request = new Request('https://private-site.example/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer attacker-controlled',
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
  assert.equal(observed.init.headers.get('authorization'), env.COMMANDER_UPSTREAM_AUTHORIZATION);
  assert.equal(observed.init.headers.get('cookie'), null);
  assert.equal(observed.init.headers.get('x-forward-me'), null);
  assert.equal(observed.init.headers.get('mcp-session-id'), 'session-1');
  assert.equal(
    new TextDecoder().decode(observed.init.body),
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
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
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      { env, fetchImpl: async () => upstream },
    );
    assert.equal(response.status, 502);
    const body = await response.text();
    assert.doesNotMatch(body, /sensitive|evil/);
  }
});
