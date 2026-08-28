import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GatewayForwardAuthError,
  adaptRemoteRouterWithGatewayAuth,
} from '../../packages/gateway/src/forward-auth-adapter.mjs';

function fakeRouter() {
  const calls = [];
  return {
    size: 1,
    calls,
    has: (id) => id === 'dev_remote',
    async forward(deviceId, request, options) {
      calls.push({ deviceId, request, options });
      return { ok: true };
    },
  };
}

test('adapter is a no-op when gateway auth is not required', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: false, bearerConfigured: false });
  assert.equal(router, inner);
  await router.forward('dev_remote', { params: { name: 'machine.run' } });
  assert.equal(inner.calls.length, 1);
});

test('adapter is a no-op when bearer is already configured (HTTP 401 is the gate)', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: true, bearerConfigured: true });
  assert.equal(router, inner);
});

test('adapter keeps has() and blocks screenshot forward without calling inner', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: true, bearerConfigured: false });
  assert.equal(router.has('dev_remote'), true);
  await assert.rejects(
    () => router.forward('dev_remote', { params: { name: 'machine.screenshot' } }),
    (err) => err instanceof GatewayForwardAuthError && err.code === 'SCREEN_CAPTURE_AUTH_REQUIRED',
  );
  assert.equal(inner.calls.length, 0);
});

test('adapter blocks machine.run and machine.task the same way', async () => {
  const inner = fakeRouter();
  const router = adaptRemoteRouterWithGatewayAuth(inner, { requireAuth: true, bearerConfigured: false });
  await assert.rejects(
    () => router.forward('dev_remote', { params: { name: 'machine.run' } }),
    (err) => err instanceof GatewayForwardAuthError && err.code === 'GATEWAY_AUTH_REQUIRED',
  );
  await assert.rejects(
    () => router.forward('dev_remote', { params: { name: 'machine.task' } }),
    (err) => err instanceof GatewayForwardAuthError && err.code === 'GATEWAY_AUTH_REQUIRED',
  );
  assert.equal(inner.calls.length, 0);
});
