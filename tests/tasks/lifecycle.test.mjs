// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/supervisor.js';
import { Policy } from '../../packages/policy/src/index.js';
import { TaskRunner } from '../../packages/tasks/src/index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(script) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-task-life-'));
  const agent = path.join(cwd, 'fake-agent');
  await fs.writeFile(agent, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  const policy = Policy.forMcp({
    principal: { id: 'task-life-test', kind: 'mcp' },
    allowedDirectories: [cwd],
  });
  const supervisor = new JobSupervisor({ device_id: 'dev_tasklife', policy });
  const runner = new TaskRunner({ supervisor, binaries: { cursor: agent } });
  return { cwd, runner, supervisor };
}

test('async task lifecycle starts, reports running, then completes', async () => {
  const { cwd, runner, supervisor } = await fixture('sleep 0.15; printf lifecycle-ok');
  try {
    const started = runner.start({ task_id: 'task_life_done', agent_type: 'cursor', prompt: 'go', cwd });
    assert.equal(started.status, 'running');
    assert.match(started.evidence.job_id, /^job_/);
    assert.equal(runner.status(started.task_id).status, 'running');
    await sleep(300);
    const done = runner.status(started.task_id);
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'lifecycle-ok');
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('async task cancellation rejects the task through the same job supervisor', async () => {
  const { cwd, runner, supervisor } = await fixture('sleep 5; printf should-not-finish');
  try {
    const started = runner.start({ task_id: 'task_life_cancel', agent_type: 'cursor', prompt: 'go', cwd });
    assert.equal(started.status, 'running');
    const cancelled = runner.cancel(started.task_id);
    assert.equal(cancelled.status, 'rejected');
    assert.equal(cancelled.evidence.job_id, started.evidence.job_id);
    await sleep(100);
    assert.equal(runner.status(started.task_id).status, 'rejected');
    assert.equal(runner.status('task_missing'), null);
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
