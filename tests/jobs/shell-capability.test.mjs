// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

async function withJob(capabilities, fn) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-policy-'));
  const device_id = newId('dev');
  const policy = Policy.sandboxed({ allowedDirectories: [cwd], capabilities });
  const supervisor = new JobSupervisor({ device_id, policy });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    await fn({ supervisor, session, device_id });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('direct supervisor command-string is denied without process.shell', async () => {
  await withJob([], async ({ supervisor, session, device_id }) => {
    assert.throws(
      () => supervisor.spawnSync({
        device_id,
        session_id: session.session_id,
        command: 'printf denied',
      shell: '/bin/sh',
        timeoutMs: 5000,
      }),
      (error) => error instanceof PolicyDeniedError && /process.shell/.test(error.message),
    );
    assert.equal(supervisor.jobs.size, 0, 'denied request must never spawn a job');
  });
});

test('argv execution remains permitted without shell capability', async () => {
  await withJob([], async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-p', '2 + 3'],
      timeoutMs: 5000,
    });
    assert.equal(result.stdout.trim(), '5');
  });
});

test('explicit process.shell capability permits a command-string', async () => {
  await withJob(['process.shell'], async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf allowed',
      shell: '/bin/sh',
      timeoutMs: 5000,
    });
    assert.equal(result.stdout.trim(), 'allowed');
  });
});

test('malformed stdin never launches a process', async () => {
  await withJob([], async ({ supervisor, session, device_id }) => {
    assert.throws(
      () => supervisor.run({
        device_id,
        session_id: session.session_id,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        stdin: { unexpected: true },
        timeoutMs: 5000,
      }),
      /stdin must be a string/,
    );
    assert.equal(supervisor.jobs.size, 0, 'invalid stdin must not spawn a child');
  });
});
