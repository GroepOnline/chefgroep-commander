import assert from 'node:assert/strict';
import test from 'node:test';
import { detectLinuxIsolation, tryApplyLinuxSandbox } from '../../packages/policy/src/index.js';

test('linux isolation detect is read-only and apply is a default no-op', () => {
  const detected = detectLinuxIsolation();
  assert.equal(typeof detected.linux, 'boolean');
  assert.equal(typeof detected.userNamespace, 'boolean');
  assert.equal(typeof detected.seccompSupported, 'boolean');
  assert.equal(typeof detected.landlockListed, 'boolean');
  assert.equal(typeof detected.cgroupV2, 'boolean');

  const skipped = tryApplyLinuxSandbox({ enabled: false });
  assert.equal(skipped.applied, false);
  assert.equal(skipped.reason, 'disabled');

  if (!detected.linux) {
    const r = tryApplyLinuxSandbox({ enabled: true });
    assert.equal(r.applied, false);
    assert.equal(r.reason, 'not-linux');
    return;
  }
  const attempted = tryApplyLinuxSandbox({ enabled: true });
  assert.equal(attempted.applied, false, 'JS path must never enable a host kernel sandbox');
});
