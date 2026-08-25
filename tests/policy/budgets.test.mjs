import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';

async function withJob(fn, policy) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'che-166-budget-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    return await fn({ supervisor, session, device_id });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('exec rate limit fail-closes the second spawn in the window', async () => {
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    rateLimits: { execPerMinute: 1, writePerMinute: 100 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    const first = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf one',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(first.result.stdout, 'one');
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf two',
        }),
      (err) => err instanceof PolicyDeniedError && /rate limit/.test(err.message),
    );
  }, policy);
});

test('step budget fail-closes after the configured spawn count', async () => {
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { stepCount: 1, wallTimeMs: 30_000 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf a',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf b',
        }),
      (err) => err instanceof PolicyDeniedError && /step budget/.test(err.message),
    );
  }, policy);
});

test('wall-time budget is enforced in waitFor (extend evaluateWait, do not fork)', async () => {
  const started = Date.now();
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { wallTimeMs: 200, stepCount: 10 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'sleep 2',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.wait_reason, 'budget');
    assert.ok(Date.now() - started < 1500);
  }, policy);
});
