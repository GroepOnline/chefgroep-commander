import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  GatewayForwardAuthError,
  adaptRemoteRouterWithGatewayAuth,
  callerAuthenticated,
  gatewayHopDenial,
} from '../../packages/gateway/src/forward-auth-adapter.mjs';

// Mirrors the identities minted by packages/gateway/src/server.mjs and oauth.mjs.
const ANONYMOUS = Object.freeze({ kind: 'anonymous', sub: 'gateway-loopback', plane: 'local' });
const STATIC_BEARER = Object.freeze({
  kind: 'static',
  sub: 'gateway-bearer',
  plane: 'local',
  principal: Object.freeze({ id: 'static:gateway-bearer', kind: 'service' }),
});
const OAUTH = Object.freeze({
  kind: 'oauth',
  sub: 'alice',
  plane: 'internal',
  scopes: Object.freeze(['commander:read', 'commander:execute']),
  principal: Object.freeze({ id: 'oauth:["internal","alice"]', kind: 'oauth' }),
});

const SCREENSHOT = {
  params: { name: 'machine.screenshot', arguments: { device_id: 'dev_remote' } },
};
const RUN = { params: { name: 'machine.run', arguments: { device_id: 'dev_remote' } } };
const TASK = { params: { name: 'machine.task', arguments: { device_id: 'dev_remote' } } };

function fakeRouter() {
  const calls = [];
  return {
    size: 1,
    calls,
    has: (id) => id === 'dev_remote',
    routeFor: (id) => (id === 'dev_remote' ? 'https://remote.example' : null),
    async forward(deviceId, request, options) {
      calls.push({ deviceId, request, options });
      return { ok: true };
    },
  };
}

function isDenial(code) {
  return (err) => err instanceof GatewayForwardAuthError && err.code === code;
}

test('callerAuthenticated accepts only identities the gateway resolved to a principal', () => {
  assert.equal(callerAuthenticated(STATIC_BEARER), true);
  assert.equal(callerAuthenticated(OAUTH), true);
  assert.equal(callerAuthenticated(ANONYMOUS), false);
  assert.equal(callerAuthenticated(undefined), false);
  assert.equal(callerAuthenticated(null), false);
  assert.equal(callerAuthenticated('static'), false);
  assert.equal(callerAuthenticated({ kind: 'static' }), false);
  assert.equal(callerAuthenticated({ kind: 'static', principal: {} }), false);
  assert.equal(callerAuthenticated({ kind: 'static', principal: { id: '' } }), false);
  assert.equal(callerAuthenticated({ kind: 'anonymous', principal: { id: 'spoofed' } }), false);
});

test('gatewayHopDenial is null when auth is not required or the caller is authenticated', () => {
  assert.equal(gatewayHopDenial(SCREENSHOT, { requireAuth: false, identity: ANONYMOUS }), null);
  assert.equal(gatewayHopDenial(SCREENSHOT, { requireAuth: false }), null);
  assert.equal(gatewayHopDenial(SCREENSHOT, { requireAuth: true, identity: STATIC_BEARER }), null);
  assert.equal(gatewayHopDenial(SCREENSHOT, { requireAuth: true, identity: OAUTH }), null);
  assert.equal(gatewayHopDenial(RUN, { requireAuth: true, identity: OAUTH }), null);
});

test('gatewayHopDenial fails closed for anonymous or missing identity, typed per tool', () => {
  const screenshot = gatewayHopDenial(SCREENSHOT, { requireAuth: true, identity: ANONYMOUS });
  assert.ok(isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')(screenshot));
  assert.equal(screenshot.message, 'screen capture requires gateway bearer authentication');
  assert.ok(
    isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')(gatewayHopDenial(SCREENSHOT, { requireAuth: true }))
  );
  assert.ok(
    isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')(
      gatewayHopDenial(SCREENSHOT, { requireAuth: true, identity: null })
    )
  );
  assert.ok(
    isDenial('GATEWAY_AUTH_REQUIRED')(
      gatewayHopDenial(RUN, { requireAuth: true, identity: ANONYMOUS })
    )
  );
  assert.ok(
    isDenial('GATEWAY_AUTH_REQUIRED')(
      gatewayHopDenial(TASK, { requireAuth: true, identity: ANONYMOUS })
    )
  );
});

test('a configured server bearer is not caller identity: the legacy knob no longer opens the hop', async () => {
  const inner = fakeRouter();
  // Pre-CHE-222 callers passed bearerConfigured; without an authenticated identity the hop stays shut.
  const router = adaptRemoteRouterWithGatewayAuth(inner, {
    requireAuth: true,
    bearerConfigured: true,
  });
  assert.notEqual(router, inner);
  await assert.rejects(
    () => router.forward('dev_remote', SCREENSHOT),
    isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')
  );
  assert.equal(inner.calls.length, 0);
});

test('adapter is a no-op when gateway auth is not required', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, {
    requireAuth: false,
    identity: ANONYMOUS,
  });
  assert.equal(router, inner);
  await router.forward('dev_remote', RUN);
  assert.equal(inner.calls.length, 1);
});

test('adapter is a no-op for an authenticated caller (static bearer or OAuth principal)', async () => {
  for (const identity of [STATIC_BEARER, OAUTH]) {
    const inner = fakeRouter();
    const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: true, identity });
    assert.equal(router, inner);
    await router.forward('dev_remote', SCREENSHOT, { timeoutMs: 40_000 });
    assert.equal(inner.calls.length, 1);
    assert.equal(inner.calls[0].options.timeoutMs, 40_000);
  }
});

test('adapter returns null without a router regardless of identity', () => {
  assert.equal(
    adaptRemoteRouterWithGatewayAuth(null, { requireAuth: true, identity: STATIC_BEARER }),
    null
  );
  assert.equal(adaptRemoteRouterWithGatewayAuth(undefined, { requireAuth: false }), null);
});

test('anonymous caller keeps has()/routeFor() but cannot forward a screenshot even when inner forward would succeed', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, {
    requireAuth: true,
    identity: ANONYMOUS,
  });
  assert.notEqual(router, inner);
  assert.equal(router.size, 1);
  assert.equal(router.has('dev_remote'), true);
  assert.equal(router.has('dev_missing'), false);
  assert.equal(router.routeFor('dev_remote'), 'https://remote.example');
  assert.equal(router.routeFor('dev_missing'), null);
  await assert.rejects(
    () => router.forward('dev_remote', SCREENSHOT, { timeoutMs: 40_000 }),
    isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')
  );
  assert.equal(inner.calls.length, 0);
});

test('missing identity is treated as anonymous (fail closed)', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: true });
  assert.notEqual(router, inner);
  await assert.rejects(
    () => router.forward('dev_remote', SCREENSHOT),
    isDenial('SCREEN_CAPTURE_AUTH_REQUIRED')
  );
  assert.equal(inner.calls.length, 0);
});

test('adapter blocks machine.run and machine.task for an anonymous caller the same way', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, {
    requireAuth: true,
    identity: ANONYMOUS,
  });
  await assert.rejects(() => router.forward('dev_remote', RUN), isDenial('GATEWAY_AUTH_REQUIRED'));
  await assert.rejects(() => router.forward('dev_remote', TASK), isDenial('GATEWAY_AUTH_REQUIRED'));
  assert.equal(inner.calls.length, 0);
});

test('adapter tolerates duck-typed routers without routeFor()', () => {
  const inner = {
    size: 1,
    has: (id) => id === 'dev_remote',
    async forward() {
      return {};
    },
  };
  const router = adaptRemoteRouterWithGatewayAuth(inner, {
    requireAuth: true,
    identity: ANONYMOUS,
  });
  assert.equal(router.has('dev_remote'), true);
  assert.equal(router.routeFor('dev_remote'), undefined);
});

test('handleRpc binds hop authorization from HTTP identity before JSON-RPC method dispatch', () => {
  const server = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/gateway/src/server.mjs'),
    'utf8'
  );
  const start = server.indexOf('async function handleRpc(');
  assert.notEqual(start, -1);
  const methodDispatch = server.indexOf('const { id, method, params } = msg;', start);
  assert.notEqual(methodDispatch, -1);
  const prelude = server.slice(start, methodDispatch);
  assert.match(prelude, /callerAuthenticated\(identity\)/);
  assert.match(prelude, /adaptRemoteRouterWithGatewayAuth\(remoteRouter/);
  assert.match(prelude, /gatewayHopDenial\(msg, hopAuth\)/);
  assert.doesNotMatch(prelude, /\bmethod\s*===/);
  assert.doesNotMatch(prelude, /params\?\.name/);
});
