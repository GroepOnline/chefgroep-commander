import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CommandWorkloadGrantBroker,
  WorkloadGrantError,
} from '../../packages/targets/src/index.js';

const SECRET = 'ghs_helper_secret_value';

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-grant-helper-'));
  const helper = path.join(dir, 'grant-helper');
  const log = path.join(dir, 'calls.jsonl');
  const source = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const log = process.env.TEST_GRANT_LOG;
const write = (row) => fs.appendFileSync(log, JSON.stringify(row) + '\\n');
if (process.env.TEST_GRANT_FAIL === '1') {
  console.error('${SECRET}');
  process.exit(7);
}

if (args[0] === 'lease') {
  write({ kind: 'lease', args });
  const expires = new Date(Date.now() + 5 * 60_000).toISOString();
  console.log(JSON.stringify({
    lease_id: 'lease-helper-1',
    expires_at: expires,
    provider_expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    repository: 'GroepOnline/ChefFactory',
    permissions: { contents: 'read' },
    git: { username: 'x-access-token', password: '${SECRET}' },
  }));
  process.exit(0);
}
if (args[0] === 'release') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    write({ kind: 'release', args, input: JSON.parse(input) });
    console.log(JSON.stringify({ ok: true }));
  });
} else {
  process.exit(3);
}
`;
  await fs.writeFile(helper, source, { mode: 0o700 });
  return { dir, helper, log };
}

async function invalidLeaseFixture({ expiresAt = 'invalid' } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-grant-invalid-'));
  const helper = path.join(dir, 'grant-helper');
  const log = path.join(dir, 'calls.jsonl');
  const source = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const log = process.env.TEST_GRANT_LOG;
const write = (row) => fs.appendFileSync(log, JSON.stringify(row) + '\\n');
if (args[0] === 'lease') {
  write({ kind: 'lease', args });
  console.log(JSON.stringify({
    lease_id: 'lease-invalid',
    expires_at: ${JSON.stringify(expiresAt)},
    git: { username: 'x-access-token', password: '${SECRET}' },
  }));
  process.exit(0);
}
if (args[0] === 'release') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    write({ kind: 'release', args, input: JSON.parse(input) });
    console.log(JSON.stringify({ ok: true }));
  });
} else process.exit(3);
`;
  await fs.writeFile(helper, source, { mode: 0o700 });
  return { dir, helper, log };
}
test('command broker leases and revokes without token in argv', async () => {
  const { dir, helper, log } = await fixture();
  try {
    const broker = new CommandWorkloadGrantBroker({
      command: helper,
      env: { TEST_GRANT_LOG: log },
      ttlSeconds: 600,
    });
    const lease = await broker.lease(['grant://github/read-only'], {
      repository: 'https://github.com/GroepOnline/ChefFactory.git',
      purpose: 'git.clone',
    });
    assert.equal(lease.git.password, SECRET);
    await broker.release(lease.lease_id);
    const rows = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows[0].args, [
      'lease', '--repository', 'GroepOnline/ChefFactory', '--ttl-seconds', '600',
    ]);
    assert.equal(JSON.stringify(rows[0]).includes(SECRET), false);
    assert.deepEqual(rows[1].args, ['release']);
    assert.equal(rows[1].input.token, SECRET);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('command broker fails before helper for unsupported grants', async () => {
  const { dir, helper, log } = await fixture();
  try {
    const broker = new CommandWorkloadGrantBroker({ command: helper, env: { TEST_GRANT_LOG: log } });
    await assert.rejects(
      broker.lease(['grant://github/write'], {
        repository: 'https://github.com/GroepOnline/ChefFactory.git',
      }),
      WorkloadGrantError,
    );
    await assert.rejects(fs.access(log));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('command broker never repeats helper stderr secrets', async () => {
  const { dir, helper, log } = await fixture();
  try {
    const broker = new CommandWorkloadGrantBroker({
      command: helper,
      env: { TEST_GRANT_LOG: log, TEST_GRANT_FAIL: '1' },
    });
    let failure;
    try {
      await broker.lease(['grant://github/read-only'], {
        repository: 'https://github.com/GroepOnline/ChefFactory.git',
      });
    } catch (error) { failure = error; }
    assert.ok(failure instanceof WorkloadGrantError);
    assert.equal(String(failure.message).includes(SECRET), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('command broker revokes a helper token when lease expiry validation fails', async () => {
  const { dir, helper, log } = await invalidLeaseFixture({
    expiresAt: new Date(Date.now() + 16 * 60_000).toISOString(),
  });
  try {
    const broker = new CommandWorkloadGrantBroker({
      command: helper,
      env: { TEST_GRANT_LOG: log },
    });
    await assert.rejects(
      broker.lease(['grant://github/read-only'], {
        repository: 'https://github.com/GroepOnline/ChefFactory.git',
      }),
      WorkloadGrantError,
    );
    const rows = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows[1].args, ['release']);
    assert.equal(rows[1].input.token, SECRET);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('command broker requires an explicit absolute helper path', () => {
  assert.throws(
    () => new CommandWorkloadGrantBroker({ command: 'company-control-github-grant' }),
    WorkloadGrantError,
  );
});
