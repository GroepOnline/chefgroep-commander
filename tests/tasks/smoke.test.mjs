import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskRunner, normalizeTaskRequest } from '../../packages/tasks/src/index.js';

class FakeSupervisor {
  constructor(result) {
    this.device_id = 'dev_test';
    this.result = result;
    this.calls = [];
  }

  openSession(opts) {
    this.calls.push(['openSession', opts]);
    return { session_id: 'ses_test', ...opts };
  }

  async run(opts) {
    this.calls.push(['run', opts]);
    return { result: this.result };
  }
}

test('normalizes the bounded legacy task request', () => {
  const task = normalizeTaskRequest({
    task_id: 'task_fixed',
    agentType: 'codex',
    prompt: '  repair tests  ',
    cwd: '/work/repo',
    timeoutMs: 5000,
  });
  assert.deepEqual(task, {
    task_id: 'task_fixed',
    agent_type: 'codex',
    prompt: 'repair tests',
    cwd: '/work/repo',
    timeout_ms: 5000,
  });
});

test('TaskRunner delegates process ownership to JobSupervisor contract', async () => {
  const supervisor = new FakeSupervisor({
    status: 'exited',
    exit_code: 0,
    device_id: 'dev_test',
    session_id: 'ses_test',
    job_id: 'job_test',
    snapshot_id: null,
    audit_id: 'audit_test',
  });
  const events = [];
  const runner = new TaskRunner({ supervisor, onEvent: (event) => events.push(event) });

  const task = await runner.run({
    task_id: 'task_test',
    agent_type: 'codex',
    prompt: 'repair tests',
    cwd: '/work/repo',
    timeout_ms: 5000,
  });

  assert.equal(task.status, 'done');
  assert.equal(task.evidence.job_id, 'job_test');
  assert.equal(task.evidence.audit_id, 'audit_test');
  assert.equal(supervisor.calls[1][1].executable, 'codex');
  assert.equal(supervisor.calls[1][1].wait, 'exit');
  assert.equal(supervisor.calls[1][1].timeoutMs, 5000);
  assert.deepEqual(events.map((event) => event.type), ['task.started', 'task.done']);
});

test('spawn/runtime errors become failed task results instead of orphan state', async () => {
  const supervisor = new FakeSupervisor(null);
  supervisor.run = async () => {
    throw new Error('agent binary missing');
  };
  const runner = new TaskRunner({ supervisor });
  const task = await runner.run({
    task_id: 'task_fail',
    agent_type: 'cursor',
    prompt: 'repair tests',
    cwd: '/work/repo',
  });

  assert.equal(task.status, 'failed');
  assert.equal(task.error, 'agent binary missing');
  assert.equal(task.evidence.session_id, 'ses_test');
});
