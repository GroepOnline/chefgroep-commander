import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExecutionIdentityError,
  createExecutionIdentityEnvelope,
  executionIdentityDigest,
} from '../../packages/protocol/src/index.js';

function fixture(overrides = {}) {
  return {
    principal: { id: 'agent:cursor', kind: 'agent' },
    authentication: {
      issuer: 'cursor',
      plane: 'local',
      subject: 'agent:cursor',
      audience: ['commander', 'operator-hub', 'commander'],
      method: 'plugin',
    },
    scope: { tenant_id: 'chefgroep', namespace_id: 'company-control' },
    authorization: {
      decision: 'allow',
      policy_class: 'sandboxed',
      policy_id: 'policy:commander-default',
      decision_id: 'decision:1',
      capabilities: ['fs.read:/repo', 'process.exec:sandboxed', 'fs.read:/repo'],
    },
    credential: {
      credential_id: 'connection:cursor',
      grant_id: 'grant:123',
      expires_at: '2026-09-06T16:00:00Z',
      revocation_ref: 'factory://grants/grant:123',
    },
    request: {
      request_id: 'req:123',
      trace_id: 'trace:123',
      audit_correlation_id: 'audit:123',
    },
    ...overrides,
  };
}

test('execution identity normalizes one cross-surface envelope', () => {
  const identity = createExecutionIdentityEnvelope(fixture());
  assert.equal(identity.schema_version, 1);
  assert.deepEqual(identity.authentication.audience, ['commander', 'operator-hub']);
  assert.deepEqual(identity.authorization.capabilities, [
    'fs.read:/repo',
    'process.exec:sandboxed',
  ]);
  assert.equal(identity.scope.tenant_id, 'chefgroep');
  assert.equal(identity.credential.grant_id, 'grant:123');
  assert.equal(identity.request.request_id, 'req:123');
  assert.equal(Object.isFrozen(identity), true);
  assert.equal(Object.isFrozen(identity.authorization.capabilities), true);
});

test('execution identity requires explicit principal, issuer plane and policy decision', () => {
  assert.throws(() => createExecutionIdentityEnvelope({}), ExecutionIdentityError);
  assert.throws(
    () =>
      createExecutionIdentityEnvelope(
        fixture({ authentication: { issuer: 'cursor', plane: 'mystery' } })
      ),
    ExecutionIdentityError
  );
  assert.throws(
    () => createExecutionIdentityEnvelope(fixture({ authorization: { decision: 'maybe' } })),
    ExecutionIdentityError
  );
});

test('credential metadata rejects secret-bearing fields', () => {
  assert.throws(
    () => createExecutionIdentityEnvelope(fixture({ credential: { token: 'do-not-store-this' } })),
    (error) => error instanceof ExecutionIdentityError && error.code === 'SECRET_MATERIAL_FORBIDDEN'
  );
  assert.throws(
    () =>
      createExecutionIdentityEnvelope(fixture({ credential: { api_key: 'do-not-store-this' } })),
    /must never contain credential material/
  );
});

test('execution identity rejects undocumented fields instead of silently widening authority', () => {
  assert.throws(
    () =>
      createExecutionIdentityEnvelope(
        fixture({ authorization: { decision: 'allow', role: 'admin' } })
      ),
    /not allowed/
  );
  assert.throws(() => createExecutionIdentityEnvelope({ ...fixture(), root: true }), /not allowed/);
});

test('execution identity digest is stable across set ordering', () => {
  const a = fixture();
  const b = fixture({
    authentication: { ...fixture().authentication, audience: ['operator-hub', 'commander'] },
    authorization: {
      ...fixture().authorization,
      capabilities: ['process.exec:sandboxed', 'fs.read:/repo'],
    },
  });
  assert.equal(executionIdentityDigest(a), executionIdentityDigest(b));
});

test('deny decisions are valid evidence and retain zero granted capabilities', () => {
  const identity = createExecutionIdentityEnvelope(
    fixture({
      authorization: { decision: 'deny', policy_class: 'sandboxed', capabilities: [] },
      credential: {},
    })
  );
  assert.equal(identity.authorization.decision, 'deny');
  assert.deepEqual(identity.authorization.capabilities, []);
});

test('normalized and serialized envelopes retain the same stable digest', () => {
  const input = fixture();
  const normalized = createExecutionIdentityEnvelope(input);
  assert.equal(executionIdentityDigest(normalized), executionIdentityDigest(input));
  assert.equal(
    executionIdentityDigest(JSON.parse(JSON.stringify(normalized))),
    executionIdentityDigest(input)
  );
  assert.throws(
    () => createExecutionIdentityEnvelope({ ...input, schema_version: 2 }),
    /schema_version/
  );
  assert.throws(() => executionIdentityDigest(fixture({ request: {} })), /request_id/);
});

test('nested request fields and malformed optional objects fail closed', () => {
  assert.throws(
    () =>
      createExecutionIdentityEnvelope(
        fixture({ request: { request_id: 'req:123', token: 'forbidden' } })
      ),
    /not allowed/
  );
  for (const field of ['scope', 'credential', 'request']) {
    for (const value of [false, 0, '', []]) {
      assert.throws(
        () => createExecutionIdentityEnvelope(fixture({ [field]: value })),
        /must be an object/
      );
    }
  }
  assert.throws(
    () =>
      createExecutionIdentityEnvelope(fixture({ request: {} }), { randomUUID: () => undefined }),
    /safe identifier/
  );
});

test('credential expiry requires a timestamp rather than a parseable informal date', () => {
  for (const expires_at of ['tomorrow', '2026-09-06', 'September 6, 2026']) {
    assert.throws(
      () => createExecutionIdentityEnvelope(fixture({ credential: { expires_at } })),
      /ISO timestamp/
    );
  }
});

test('credential expiry rejects impossible calendar dates and accepts leap years', () => {
  for (const expires_at of [
    '2026-02-30T16:00:00Z',
    '2026-02-29T16:00:00+02:00',
    '2100-02-29T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2026-09-06T24:00:00Z',
  ]) {
    assert.throws(
      () => createExecutionIdentityEnvelope(fixture({ credential: { expires_at } })),
      /calendar timestamp/
    );
  }
  for (const expires_at of [
    '2024-02-29T16:00:00Z',
    '2000-02-29T16:00:00+02:00',
    '2026-04-30T23:59:59.123-03:00',
  ]) {
    const identity = createExecutionIdentityEnvelope(fixture({ credential: { expires_at } }));
    assert.equal(identity.credential.expires_at, expires_at);
    assert.match(executionIdentityDigest(identity), /^[0-9a-f]{64}$/);
  }
});
