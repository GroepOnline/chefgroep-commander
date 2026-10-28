// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';
import { Policy, PolicyDeniedError, uxCommandBlocked } from '../../packages/policy/src/index.js';

async function withJob(fn, policy) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'che-166-ux-'));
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

test('blockedCommands is UX-only and is not the spawn authorization gate', async () => {
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    capabilities: ['process.shell'],
    blockedCommands: ['printf', 'rm'],
  });
  assert.equal(uxCommandBlocked('printf hello', policy.blockedCommands), true);
  assert.equal(policy.uxBlocked('rm -rf /'), true);
  await withJob(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf allowed-by-capability',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(result.stdout, 'allowed-by-capability');
  }, policy);
});

test('missing process.exec capability fail-closes spawn regardless of blockedCommands', async () => {
  const policy = new Policy({
    class: 'sandboxed',
    principal: { id: 'none', kind: 'chatgpt' },
    capabilities: ['network.egress:none'],
    blockedCommands: [],
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf x',
        }),
      PolicyDeniedError,
    );
  }, policy);
});
