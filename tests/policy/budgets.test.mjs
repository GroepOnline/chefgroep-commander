// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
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
    capabilities: ['process.shell'],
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
      (err) => err instanceof PolicyDeniedError && /rate limit/.test(err.message)
    );
  }, policy);
});

test('step budget fail-closes a request that exceeds its spawn count', async () => {
  const policy = Policy.sandboxed({
    capabilities: ['process.shell'],
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { stepCount: 1, wallTimeMs: 30_000 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    // One logical request may share an explicit policy across its execs.
    const requestPolicy = supervisor.leasePolicy();
    supervisor.prepareRun({
      device_id,
      session_id: session.session_id,
      command: 'printf a',
      policy: requestPolicy,
    });
    assert.throws(
      () =>
        supervisor.prepareRun({
          device_id,
          session_id: session.session_id,
          command: 'printf b',
          policy: requestPolicy,
        }),
      (err) => err instanceof PolicyDeniedError && /step budget/.test(err.message)
    );
    // Jobs outside that request lease fresh budgets: gateway uptime or one
    // exhausted request never starves the next one (#56).
    const fresh = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf c',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(fresh.result.stdout, 'c');
  }, policy);
});

test('spawnSync honors an explicit request policy lease', async () => {
  const policy = Policy.sandboxed({
    capabilities: ['process.shell'],
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { stepCount: 1, wallTimeMs: 30_000 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    const requestPolicy = supervisor.leasePolicy();
    const first = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'printf one',
      policy: requestPolicy,
    });
    const result = await supervisor.waitFor(first, { wait: 'exit', timeoutMs: 5000 });
    assert.equal(result.stdout, 'one');
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf two',
          policy: requestPolicy,
        }),
      (err) => err instanceof PolicyDeniedError && /step budget/.test(err.message)
    );
  }, policy);
});

test('wall-time budget is enforced in waitFor (extend evaluateWait, do not fork)', async () => {
  const started = Date.now();
  const policy = Policy.sandboxed({
    capabilities: ['process.shell'],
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

test('Policy.lease resets wall-time and step budgets and shares the rate limiter', () => {
  let fakeNow = 1_000;
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    rateLimits: { execPerMinute: 3 },
    budgets: { wallTimeMs: 1_000, stepCount: 1 },
    now: () => fakeNow,
  });
  policy.assertExec(); // base: 1/1 step, 1/3 exec used
  fakeNow = 60_000; // gateway alive far beyond the per-request budget
  const lease = policy.lease();
  assert.equal(lease.remainingWallTimeMs(), 1_000);
  lease.assertExec(); // fresh step budget, does not throw
  assert.throws(() => policy.assertExec(), /step budget exceeded/); // base counters untouched
  assert.throws(() => policy.lease().assertExec(), /rate limit/); // limiter is shared
});

test('gateway uptime does not starve the wall-time budget of a new job', async () => {
  let fakeNow = 1_000;
  const policy = Policy.sandboxed({
    capabilities: ['process.shell'],
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { wallTimeMs: 1_000 },
    now: () => fakeNow,
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    fakeNow = 60_000; // gateway alive far beyond the per-request budget
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf aged',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.stdout, 'aged');
    assert.equal(result.wait_reason, 'exit');
  }, policy);
});

test('delayed wait does not double-count elapsed job budget', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 0 });
  const child = new EventEmitter();
  const job = {
    started: 0,
    budgetMs: 1_500,
    policy: { remainingWallTimeMs: () => 1_500 - Date.now() },
    ring: { lastOutputAt: 0, combinedString: () => '' },
    child,
    exited: false,
  };
  // The job is still running after more than half its lease has elapsed.
  // Reading the remaining lease here and subtracting job age again would
  // return a budget timeout immediately instead of waiting for completion.
  t.mock.timers.tick(800);
  let settled = false;
  const waiting = JobSupervisor.prototype.waitFor.call(
    { _result: (_job, decision) => decision },
    job,
    { wait: 'timeout', timeoutMs: 4_000 }
  ).then((result) => { settled = true; return result; });
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(200);
  job.exited = true;
  child.emit('close');
  assert.equal((await waiting).reason, 'exit');
});

test('step budget resets per job instead of gateway lifetime', async () => {
  const policy = Policy.sandboxed({
    capabilities: ['process.shell'],
    principal: { id: 'mcp', kind: 'chatgpt' },
    budgets: { stepCount: 1 },
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    const first = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf a',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(first.result.stdout, 'a');
    const second = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf b',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(second.result.stdout, 'b');
  }, policy);
});
