import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  runWithCommanderd,
  runWithCommanderdClient,
} from '../../packages/jobs/src/native-runner.js';
import { CommanderdClient } from '../../packages/jobs/src/commanderd-client.js';

async function fakeCommanderd(cwd) {
  const file = path.join(cwd, 'fake-commanderd');
  await fs.writeFile(
    file,
    `#!/usr/bin/env node
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  process.stdout.write(JSON.stringify({
    snapshot: {
      device_id: input.device_id,
      session_id: input.session_id,
      job_id: input.job_id,
      pid: process.pid,
      pgid: process.pid,
      state: 'exited',
      exit_code: 0,
      signal: null,
      stdout: 'native-seam:' + (process.env.CHEF_NATIVE_RUNNER_SECRET || ''),
      stderr: '',
      stdout_cursor: 11,
      stderr_cursor: 0
    },
    wait_reason: 'exit',
    duration_ms: 7
  }));
});
`,
    { mode: 0o700 }
  );
  return file;
}

test('native runner maps commanderd output into protocol v1 without leaking parent env', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-runner-'));
  process.env.CHEF_NATIVE_RUNNER_SECRET = 'must-not-inherit';
  try {
    const binary = await fakeCommanderd(cwd);
    const result = await runWithCommanderd({
      commanderdPath: binary,
      statePath: path.join(cwd, 'runtime.json'),
      prepared: {
        device_id: 'dev-native',
        session_id: 'ses-native',
        job_id: 'job-native',
        command: 'printf native-seam',
        cwd,
        env: { PATH: process.env.PATH || '' },
      },
      timeoutMs: 1000,
      host: 'dev-native',
    });
    assert.equal(result.protocol, 'chefgroep.commander.protocol.v1');
    assert.equal(result.status, 'exited');
    assert.equal(result.stdout, 'native-seam:');
    assert.equal(result.device_id, 'dev-native');
    assert.equal(result.session_id, 'ses-native');
    assert.equal(result.job_id, 'job-native');
    assert.equal(result.stdout_cursor, 11);
    assert.equal(result.stderr_cursor, 0);
  } finally {
    delete process.env.CHEF_NATIVE_RUNNER_SECRET;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native runner refuses an unpersisted runtime boundary', () => {
  assert.throws(
    () =>
      runWithCommanderd({
        commanderdPath: '/missing',
        statePath: null,
        prepared: { command: 'true' },
      }),
    /persistent runtime state/
  );
});

async function stopOwnedChild(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
}

function preparedRun(cwd) {
  return {
    device_id: 'dev-overrun',
    session_id: 'ses-overrun',
    job_id: 'job-overrun',
    command: 'must-not-run',
    cwd,
    env: { PATH: process.env.PATH || '' },
  };
}

test('a snapshot timeout after spawn cancels the native job', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-cancel-'));
  const prepared = preparedRun(cwd);
  const calls = [];
  const client = {
    requestTimeoutMs: 30_000,
    async spawn(input) {
      calls.push(['spawn', input.job_id]);
    },
    async writeStdin() {
      // no stdin in this test
    },
    async closeStdin() {
      // no stdin close needed in this test
    },
    async snapshot() {
      throw new Error("commanderd request 'snapshot' timed out after 50ms");
    },
    async cancel(jobId, options) {
      calls.push(['cancel', jobId, options]);
      return { state: 'cancelled' };
    },
  };
  try {
    await assert.rejects(
      () => runWithCommanderdClient({ client, prepared, timeoutMs: 1_000 }),
      /'snapshot' timed out after 50ms/
    );
    assert.deepEqual(calls, [
      ['spawn', 'job-overrun'],
      ['cancel', 'job-overrun', { timeoutMs: 2_000 }],
    ]);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

function processPresent(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

test(
  'hard timeout never signals an unverified ledger PGID and reports pending cleanup',
  { timeout: 15_000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-ownership-'));
    const foreign = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
    try {
      await once(foreign, 'spawn');
      const logFile = path.join(cwd, 'signals.log');
      const pidFile = path.join(cwd, 'controller.pid');
      const binary = path.join(cwd, 'fake-hang.sh');
      await fs.writeFile(
        binary,
        `#!/bin/sh
printf '%s' "$$" > ${JSON.stringify(pidFile)}
: > ${JSON.stringify(logFile)}
trap 'printf "SIGTERM\\n" >> ${JSON.stringify(logFile)}' TERM
i=0
while [ "$i" -lt 10 ]; do
  /bin/sleep 1 </dev/null >/dev/null 2>&1 &
  wait "$!"
  i=$((i + 1))
done
exit 3
`,
        { mode: 0o700 }
      );
      const statePath = path.join(cwd, 'runtime.json');
      await fs.writeFile(
        statePath,
        JSON.stringify({
          schema_version: 1,
          device_id: 'dev-overrun',
          sessions: [],
          tasks: [],
          jobs: [
            {
              job_id: 'job-overrun',
              session_id: 'ses-overrun',
              pid: foreign.pid,
              pgid: foreign.pid,
              state: 'running',
              runtime_owner: 'commanderd',
              exit_code: null,
              signal: null,
              reason: null,
              updated_at_ms: 1,
            },
          ],
        })
      );
      let failure;
      try {
        await runWithCommanderd({
          commanderdPath: binary,
          statePath,
          prepared: preparedRun(cwd),
          timeoutMs: 10,
          // A busy runner can take longer than the production grace to schedule
          // the fixture's signal handler; the receipt must not depend on that race.
          killGraceMs: 2_000,
          host: 'dev-overrun',
        });
      } catch (error) {
        failure = error;
      }
      assert.equal(foreign.exitCode, null, 'the ledger does not own this live fixture');
      assert.equal(foreign.signalCode, null, 'historical PGID must not authorize SIGKILL');
      assert.equal(processPresent(foreign.pid), true);
      assert.equal(failure?.code, 'NATIVE_CLEANUP_PENDING');
      assert.equal(failure?.cleanup_pending, true);
      assert.match(failure.message, /^native_cleanup_pending:/);
      assert.match(await fs.readFile(logFile, 'utf8'), /SIGTERM/);
      const controllerPid = Number(await fs.readFile(pidFile, 'utf8'));
      const deadline = Date.now() + 1500;
      while (processPresent(controllerPid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(processPresent(controllerPid), false, 'the owned controller must be terminated');
      // The bridge must not invent a completed-cleanup ledger write either.
      assert.equal(JSON.parse(await fs.readFile(statePath, 'utf8')).jobs[0].state, 'running');
    } finally {
      await stopOwnedChild(foreign);
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
);

test(
  'a success response after the watchdog deadline cannot hide uncertain cleanup',
  { timeout: 15_000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-late-success-'));
    try {
      const binary = path.join(cwd, 'fake-late.cjs');
      await fs.writeFile(
        binary,
        `#!${process.execPath}
let raw = '', input;
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => { input = JSON.parse(raw); });
process.on('SIGTERM', () => {
  process.stdout.write(JSON.stringify({ snapshot: {
    device_id: input.device_id, session_id: input.session_id, job_id: input.job_id,
    pid: process.pid, pgid: process.pid, state: 'exited', exit_code: 0,
    signal: null, stdout: 'late success', stderr: '',
  }, wait_reason: 'exit', duration_ms: 2001 }), () => process.exit(0));
});
setInterval(() => {}, 1000);
setTimeout(() => process.exit(3), 10000).unref();
`,
        { mode: 0o700 }
      );
      await assert.rejects(
        () =>
          runWithCommanderd({
            commanderdPath: binary,
            statePath: path.join(cwd, 'runtime.json'),
            prepared: preparedRun(cwd),
            timeoutMs: 10,
          }),
        (error) => error.code === 'NATIVE_CLEANUP_PENDING' && error.cleanup_pending === true
      );
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
);

test(
  'transport ready with pending cleanup rejects native work and keeps runtime readable',
  { timeout: 10_000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-quarantine-'));
    let client;
    try {
      const binary = path.join(cwd, 'fake-quarantine.cjs');
      const calls = path.join(cwd, 'calls.jsonl');
      await fs.writeFile(
        binary,
        `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
process.stdout.write(JSON.stringify({ event: 'ready', reconcile: { cleanup_pending: 1 } }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(request.action) + '\\n');
  const response = request.action === 'runtime'
    ? { id: request.id, ok: true, runtime: { jobs: [{ cleanup_pending: true, state: 'lost' }] } }
    : { id: request.id, ok: false, error: 'native_cleanup_pending: operator cleanup is required' };
  process.stdout.write(JSON.stringify(response) + '\\n');
}).on('close', () => process.exit(0));
`,
        { mode: 0o700 }
      );
      client = new CommanderdClient({
        commanderdPath: binary,
        statePath: path.join(cwd, 'runtime.json'),
        deviceId: 'dev-overrun',
      });
      await assert.rejects(
        () => runWithCommanderdClient({ client, prepared: preparedRun(cwd) }),
        /^Error: native_cleanup_pending:/
      );
      assert.equal(client.readyInfo.reconcile.cleanup_pending, 1);
      const runtime = await client.runtime();
      assert.equal(runtime.jobs[0].cleanup_pending, true);
      const actions = (await fs.readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(
        actions,
        ['spawn', 'runtime'],
        'failed spawn must not enter execution or stdin fallback'
      );
    } finally {
      const owned = client?.child;
      await client?.close();
      await stopOwnedChild(owned);
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
);

test('the kill grace is a bounded integer', () => {
  assert.throws(
    () =>
      runWithCommanderd({
        commanderdPath: process.execPath,
        statePath: path.join(os.tmpdir(), 'commander-kill-grace.json'),
        prepared: preparedRun(os.tmpdir()),
        killGraceMs: -1,
      }),
    /killGraceMs must be an integer between 0 and 60000/
  );
  assert.throws(
    () =>
      runWithCommanderd({
        commanderdPath: process.execPath,
        statePath: path.join(os.tmpdir(), 'commander-kill-grace.json'),
        prepared: preparedRun(os.tmpdir()),
        killGraceMs: 'soon',
      }),
    /killGraceMs must be an integer between 0 and 60000/
  );
});

for (const mode of ['early-exit', 'watchdog-exit', 'closed-stdin-live']) {
  test(
    `native stdin ${mode} is a bounded rejection instead of an unhandled EPIPE`,
    { timeout: 15_000 },
    async () => {
      const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-stdin-'));
      let driver;
      try {
        const binary = path.join(cwd, 'fake-stdin.cjs');
        const pidFile = path.join(cwd, 'controller.pid');
        const signalFile = path.join(cwd, 'signals.log');
        await fs.writeFile(
          binary,
          `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const mode = ${JSON.stringify(mode)};
if (mode === 'early-exit') process.exit(0);
// Preopen the receipt: the handler must need one write, never open+write.
// A loaded runner can preempt the handler between open and write past the
// parent's SIGKILL grace, leaving an empty file and a false failure.
const signals = fs.openSync(${JSON.stringify(signalFile)}, 'a');
process.on('SIGTERM', () => {
  fs.writeSync(signals, 'SIGTERM\\n');
  if (mode === 'watchdog-exit') process.exit(0);
});
if (mode === 'closed-stdin-live') fs.closeSync(0);
// The fixture can retire itself after a failing driver without signalling a PID.
setInterval(() => { if (!fs.existsSync(${JSON.stringify(cwd)})) process.exit(0); }, 50);
setTimeout(() => process.exit(3), 10000).unref();
`,
          { mode: 0o700 }
        );
        const sourceUrl = new URL('../../packages/jobs/src/native-runner.js', import.meta.url).href;
        const program = `
import { mock } from 'node:test';
import { runWithCommanderd } from ${JSON.stringify(sourceUrl)};
// A starved driver can observe an expired watchdog before a real pipe error.
// Pin only the early-exit clock; both watchdog cases still run in real time.
const earlyExit = ${mode === 'early-exit'};
if (earlyExit) mock.timers.enable({ apis: ['setTimeout'] });
try {
  await runWithCommanderd({
    commanderdPath: ${JSON.stringify(binary)},
    statePath: ${JSON.stringify(path.join(cwd, 'runtime.json'))},
    prepared: { ...${JSON.stringify(preparedRun(cwd))}, stdin: 'x'.repeat(2 * 1024 * 1024) },
    timeoutMs: 10,
    // A busy runner can take far longer than the production grace to schedule
    // the fixture's signal handler; the receipt must not depend on that race.
    killGraceMs: ${mode === 'early-exit' ? 1_000 : 2_000},
  });
  console.log(JSON.stringify({ outcome: 'resolved' }));
} catch (error) {
  console.log(JSON.stringify({ outcome: 'rejected', code: error.code,
    cleanup_pending: error.cleanup_pending === true, message: error.message }));
} finally {
  if (earlyExit) mock.timers.reset();
}
`;
        driver = spawn(process.execPath, ['--input-type=module', '--eval', program], {
          stdio: ['ignore', 'pipe', 'pipe'],
          // Keep the driver bounded independently of its mocked clock.
          timeout: mode === 'early-exit' ? 12_000 : 0,
        });
        let stdout = '';
        let stderr = '';
        driver.stdout.on('data', (data) => {
          stdout += data.toString();
        });
        driver.stderr.on('data', (data) => {
          stderr += data.toString();
        });
        const [code, signal] = await once(driver, 'close');
        assert.equal(code, 0, `driver must catch the rejection: ${stderr}`);
        assert.equal(signal, null);
        const outcome = JSON.parse(stdout);
        assert.equal(outcome.outcome, 'rejected');
        if (mode === 'early-exit') {
          assert.equal(outcome.code, 'EPIPE');
          assert.equal(outcome.cleanup_pending, false);
        } else {
          assert.equal(outcome.code, 'NATIVE_CLEANUP_PENDING');
          assert.equal(outcome.cleanup_pending, true);
          assert.match(outcome.message, /^native_cleanup_pending:/);
          assert.match(await fs.readFile(signalFile, 'utf8'), /SIGTERM/);
        }
        const controllerPid = Number(await fs.readFile(pidFile, 'utf8'));
        const deadline = Date.now() + 1500;
        while (processPresent(controllerPid) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(
          processPresent(controllerPid),
          false,
          'the owned controller must not be left alive'
        );
      } finally {
        await stopOwnedChild(driver);
        await fs.rm(cwd, { recursive: true, force: true });
      }
    }
  );
}

test(
  'a nonzero controller exit keeps its status and stderr over a racing stdin error',
  { timeout: 15_000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-stdin-exit-'));
    try {
      const binary = path.join(cwd, 'fake-fail.cjs');
      await fs.writeFile(
        binary,
        `#!${process.execPath}
// Fail before consuming the payload so the parent write races this close.
process.stderr.write('fatal: run-json payload rejected\\n');
process.exit(9);
`,
        { mode: 0o700 }
      );
      await assert.rejects(
        () =>
          runWithCommanderd({
            commanderdPath: binary,
            statePath: path.join(cwd, 'runtime.json'),
            prepared: { ...preparedRun(cwd), stdin: 'x'.repeat(2 * 1024 * 1024) },
            timeoutMs: 5000,
          }),
        (error) => {
          assert.notEqual(error.code, 'EPIPE', 'exit status must win over the payload write');
          assert.match(error.message, /commanderd run-json failed \(9\)/);
          assert.match(error.message, /fatal: run-json payload rejected/);
          return true;
        }
      );
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
);

test(
  'runWithCommanderdClient awaits job_exit with zero snapshot polls and handles timeout and crash',
  { timeout: 15_000 },
  async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-exit-events-'));
    let client;
    try {
      const binary = path.join(cwd, 'fake-event-supervise.cjs');
      const actionsFile = path.join(cwd, 'actions.jsonl');
      await fs.writeFile(
        binary,
        `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-evt', reconcile: {}, events: ['job_exit'] }) + '\\n');
const jobs = new Map();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(actionsFile)}, JSON.stringify(req.action) + '\\n');
  if (req.action === 'spawn') {
    const snap = {
      device_id: 'dev-evt',
      session_id: req.session_id,
      job_id: req.job_id,
      pid: 5001,
      pgid: 5001,
      state: 'running',
      exit_code: null,
      signal: null,
      stdout: '',
      stderr: '',
      stdout_cursor: 0,
      stderr_cursor: 0,
    };
    jobs.set(req.job_id, snap);
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, snapshot: snap }) + '\\n');
    if (req.job_id === 'job-event-ok') {
      setTimeout(() => {
        const done = { ...snap, state: 'exited', exit_code: 0, stdout: 'streamed-out', stderr: 'streamed-err', stdout_cursor: 12, stderr_cursor: 12 };
        jobs.set(req.job_id, done);
        process.stdout.write(JSON.stringify({ event: 'job_exit', job_id: req.job_id, snapshot: done }) + '\\n');
      }, 60);
    }
    return;
  }
  if (req.action === 'stdin_close') {
    const snap = jobs.get(req.job_id);
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, snapshot: snap }) + '\\n');
    return;
  }
  if (req.action === 'cancel') {
    const snap = { ...jobs.get(req.job_id), state: 'cancelled', signal: '15' };
    jobs.set(req.job_id, snap);
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, snapshot: snap }) + '\\n');
    process.stdout.write(JSON.stringify({ event: 'job_exit', job_id: req.job_id, snapshot: snap }) + '\\n');
    return;
  }
  if (req.action === 'shutdown') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, cancelled_jobs: 0 }) + '\\n');
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: 'unexpected action ' + req.action }) + '\\n');
});
`,
        { mode: 0o700 }
      );
      client = new CommanderdClient({
        commanderdPath: binary,
        statePath: path.join(cwd, 'runtime.json'),
        deviceId: 'dev-evt',
      });

      const okResult = await runWithCommanderdClient({
        client,
        prepared: { ...preparedRun(cwd), job_id: 'job-event-ok' },
        timeoutMs: 2_000,
        host: 'dev-evt',
      });
      assert.equal(okResult.status, 'exited');
      assert.equal(okResult.stdout, 'streamed-out');
      assert.equal(okResult.stderr, 'streamed-err');
      assert.equal(client.exitWaiters.size, 0);

      const timeoutResult = await runWithCommanderdClient({
        client,
        prepared: { ...preparedRun(cwd), job_id: 'job-event-timeout' },
        timeoutMs: 50,
        host: 'dev-evt',
      });
      assert.equal(timeoutResult.status, 'timeout');
      assert.equal(client.exitWaiters.size, 0);

      const actions = (await fs.readFile(actionsFile, 'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(
        actions.includes('snapshot'),
        false,
        `active job waits must never fall back to snapshot polling; saw actions: ${JSON.stringify(actions)}`
      );
      assert.deepEqual(actions, ['spawn', 'stdin_close', 'spawn', 'stdin_close', 'cancel']);
    } finally {
      await client?.close();
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
);

test('runWithCommanderdClient polls metadata-only while running and fetches full output once at exit', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-meta-poll-'));
  const prepared = preparedRun(cwd);
  const snapshotCalls = [];
  let pollCount = 0;
  const client = {
    async spawn() {
      /* empty */
    },
    async writeStdin() {
      /* empty */
    },
    async closeStdin() {
      /* empty */
    },
    async snapshot(jobId, options) {
      snapshotCalls.push({ jobId, includeOutput: options?.includeOutput });
      pollCount += 1;
      const running = pollCount < 4;
      if (running && options?.includeOutput !== false) {
        throw new Error('active poll must request includeOutput: false');
      }
      const includeOutput = options?.includeOutput !== false;
      return {
        device_id: prepared.device_id,
        session_id: prepared.session_id,
        job_id: jobId,
        pid: 4242,
        pgid: 4242,
        state: running ? 'running' : 'exited',
        exit_code: running ? null : 0,
        signal: null,
        stdout: includeOutput ? 'terminal-stdout' : '',
        stderr: includeOutput ? 'terminal-stderr' : '',
        stdout_cursor: 15,
        stderr_cursor: 15,
      };
    },
    async cancel() {
      throw new Error('cancel should not be called');
    },
  };
  try {
    const result = await runWithCommanderdClient({
      client,
      prepared,
      timeoutMs: 2_000,
      pollMs: 1,
      host: 'dev-overrun',
    });
    assert.equal(result.status, 'exited');
    assert.equal(result.exit_code, 0);
    assert.equal(result.stdout, 'terminal-stdout');
    assert.equal(result.stderr, 'terminal-stderr');
    assert.equal(result.stdout_cursor, 15);
    assert.equal(result.stderr_cursor, 15);
    assert.deepEqual(snapshotCalls, [
      { jobId: prepared.job_id, includeOutput: false },
      { jobId: prepared.job_id, includeOutput: false },
      { jobId: prepared.job_id, includeOutput: false },
      { jobId: prepared.job_id, includeOutput: false },
      { jobId: prepared.job_id, includeOutput: undefined },
    ]);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
