import assert from 'node:assert/strict';
import test from 'node:test';
import { JOB_LIFECYCLE_STATES, createJobLifecycle, normalizeJobState } from '../../packages/protocol/src/index.js';

test('job lifecycle exposes the control-contract v2 state vocabulary', () => {
  assert.deepEqual(JOB_LIFECYCLE_STATES, [
    'queued','spawning','running','waiting_input','idle','detached','exited','failed','cancelled','timed_out','lost','policy_denied',
  ]);
});

test('runtime compatibility states normalize without leaking old names', () => {
  assert.equal(normalizeJobState('timeout'), 'timed_out');
  assert.equal(normalizeJobState('signaled'), 'failed');
  assert.equal(normalizeJobState('created'), 'queued');
  assert.throws(() => normalizeJobState('mystery'), /unknown job lifecycle state/);
});

test('job lifecycle shape is stable and bounded', () => {
  assert.deepEqual(createJobLifecycle({
    device_id:'dev-1', session_id:'ses-1', job_id:'job-1', state:'running', pid:42,
    stdout_cursor:9, stderr_cursor:2, owner:'commanderd', parent_task_id:'task-1',
  }), {
    device_id:'dev-1', session_id:'ses-1', job_id:'job-1', state:'running', pid:42,
    exit_code:null, signal:null, stdout_cursor:9, stderr_cursor:2,
    created_at:null, updated_at:null, owner:'commanderd', parent_task_id:'task-1',
  });
});
