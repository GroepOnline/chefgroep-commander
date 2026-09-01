import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RequestIdentityError,
  createRequestIdentity,
  idempotencyIdentity,
  requestFingerprint,
} from '../../packages/protocol/src/index.js';

test('request identity generates a stable request id and preserves optional linkage', () => {
  const identity = createRequestIdentity({
    trace_id: 'trace-1',
    parent_request_id: 'req-parent',
    audit_correlation_id: 'audit-1',
  }, { randomUUID: () => '11111111-1111-4111-8111-111111111111' });
  assert.deepEqual(identity, {
    request_id: '11111111-1111-4111-8111-111111111111',
    trace_id: 'trace-1',
    idempotency_key: null,
    parent_request_id: 'req-parent',
    audit_correlation_id: 'audit-1',
  });
  assert.equal(idempotencyIdentity(identity), 'request:11111111-1111-4111-8111-111111111111');
});

test('idempotency key becomes the semantic retry identity', () => {
  const identity = createRequestIdentity({ request_id: 'req-1', idempotency_key: 'deploy-42' });
  assert.equal(idempotencyIdentity(identity), 'idempotency:deploy-42');
});

test('request fingerprint ignores correlation fields but binds semantic arguments', () => {
  const a = requestFingerprint('machine.run', {
    request_id: 'req-a', trace_id: 'trace-a', idempotency_key: 'same', command: 'true', device_id: 'dev-1',
  });
  const b = requestFingerprint('machine.run', {
    request_id: 'req-b', trace_id: 'trace-b', idempotency_key: 'same', command: 'true', device_id: 'dev-1',
  });
  const changed = requestFingerprint('machine.run', {
    request_id: 'req-b', idempotency_key: 'same', command: 'false', device_id: 'dev-1',
  });
  assert.equal(a, b);
  assert.notEqual(a, changed);
});

test('unsafe request identity values fail closed', () => {
  assert.throws(() => createRequestIdentity({ request_id: 'contains space' }), RequestIdentityError);
  assert.throws(() => createRequestIdentity({ idempotency_key: 'x'.repeat(129) }), RequestIdentityError);
});
