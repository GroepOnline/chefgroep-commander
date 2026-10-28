// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

test('dispose prevents late child close from writing runtime persistence', async () => {
  const records = [];
  const runtimeLedger = {
    recordSession() {},
    recordJob(job, reason = null) {
      records.push({ job_id: job.job_id, state: job.state, reason });
    },
  };
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({
    device_id,
    host: 'test',
    runtimeLedger,
    policy: Policy.sandboxed({ capabilities: ['process.shell'] }),
  });
  const session = supervisor.openSession({ device_id, cwd: process.cwd() });
  const job = supervisor.spawnSync({
    device_id,
    session_id: session.session_id,
    command: 'sleep 8',
    wait: 'timeout',
    timeoutMs: 5000,
  });
  const closed = new Promise((resolve) => job.child.once('close', resolve));

  supervisor.dispose();
  const recordsAtDispose = records.length;
  assert.equal(records.at(-1)?.reason, 'supervisor_dispose');
  await closed;
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(records.length, recordsAtDispose);
});
