import assert from 'node:assert/strict';
import test from 'node:test';
import {
  shouldAppendRunAudit,
  TERMINAL_RUN_STATUSES,
} from '../../packages/jobs/src/run-audit.js';

test('non-terminal wait reasons never append run audit events', () => {
  for (const waitReason of ['snapshot', 'idle', 'regex']) {
    for (const status of TERMINAL_RUN_STATUSES) {
      assert.equal(
        shouldAppendRunAudit(status, waitReason),
        false,
        `${waitReason}/${status} must stay observation-only`,
      );
    }
  }
});

test('terminal outcomes append only when the wait reason is terminal', () => {
  for (const status of TERMINAL_RUN_STATUSES) {
    assert.equal(shouldAppendRunAudit(status, 'exit'), true, status);
  }
  assert.equal(shouldAppendRunAudit('running', 'exit'), false);
  assert.equal(shouldAppendRunAudit('exited', 'snapshot'), false);
});
