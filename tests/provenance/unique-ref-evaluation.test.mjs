import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluationExitCode } from '../../scripts/evaluate-unique-diff-census.mjs';

const healthy = {
  tests_passed: 1,
  live_census_ok: 1,
  empty_base_fail_closed: 1,
  live_class_mismatches: 0,
  origin_head_skipped: 1,
  recovery_class_c: 1,
  daytona_hold: 1,
  plugin_8400_not_land: 1,
};

test('evaluation succeeds when fixtures and all structural guards pass', () => {
  assert.equal(evaluationExitCode(healthy), 0);
});

test('completed census cannot hide a failed structural guard', () => {
  for (const guard of [
    'tests_passed',
    'live_census_ok',
    'empty_base_fail_closed',
    'origin_head_skipped',
    'recovery_class_c',
    'daytona_hold',
    'plugin_8400_not_land',
  ]) {
    assert.equal(evaluationExitCode({ ...healthy, [guard]: 0 }), 1, guard);
  }
  assert.equal(evaluationExitCode({ ...healthy, live_class_mismatches: 1 }), 1);
});

test('missing or invalid guard evidence fails closed', () => {
  for (const guard of Object.keys(healthy)) {
    const missing = { ...healthy };
    delete missing[guard];
    assert.equal(evaluationExitCode(missing), 1, `${guard} omitted`);
    for (const value of [null, true, String(healthy[guard]), -1, NaN]) {
      assert.equal(evaluationExitCode({ ...healthy, [guard]: value }), 1, `${guard}: ${value}`);
    }
  }
});
