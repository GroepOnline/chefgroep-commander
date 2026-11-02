import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveExecPolicyClass } from '../../packages/gateway/src/exec-policy.mjs';

test('resolveExecPolicyClass defaults to sandboxed', () => {
  assert.equal(resolveExecPolicyClass(undefined), 'sandboxed');
  assert.equal(resolveExecPolicyClass(''), 'sandboxed');
});

test('resolveExecPolicyClass accepts an explicit trusted declaration', () => {
  assert.equal(resolveExecPolicyClass('trusted'), 'trusted');
  assert.equal(resolveExecPolicyClass(' TRUSTED '), 'trusted');
});

test('resolveExecPolicyClass fails closed on an invalid class', () => {
  assert.throws(() => resolveExecPolicyClass('os-sandbox'), /must be sandboxed or trusted/);
  assert.throws(() => resolveExecPolicyClass('unrestricted'), /must be sandboxed or trusted/);
});
