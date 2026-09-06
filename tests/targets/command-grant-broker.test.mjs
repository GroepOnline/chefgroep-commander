import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CommandWorkloadGrantBroker,
  GitHubRepositoryPolicy,
  WorkloadGrantError,
} from '../../packages/targets/src/index.js';

const SECRET = 'ghs_helper_secret_value';
const repositoryPolicy = new GitHubRepositoryPolicy({ allowedOwners: ['ExampleOrg'] });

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
    repository: 'ExampleOrg/ExampleRepo',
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
      repositoryPolicy,
      command: helper,
      env: { TEST_GRANT_LOG: log },
      ttlSeconds: 600,
    });
    const lease = await broker.lease(['grant://github/read-only'], {
      repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
      purpose: 'git.clone',
    });
    assert.equal(lease.git.password, SECRET);
    await broker.release(lease.lease_id);
    const rows = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows[0].args, [
      'lease', '--repository', 'ExampleOrg/ExampleRepo', '--ttl-seconds', '600',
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
    const broker = new CommandWorkloadGrantBroker({ repositoryPolicy, command: helper, env: { TEST_GRANT_LOG: log } });
    await assert.rejects(
      broker.lease(['grant://github/write'], {
        repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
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
      repositoryPolicy,
      command: helper,
      env: { TEST_GRANT_LOG: log, TEST_GRANT_FAIL: '1' },
    });
    let failure;
    try {
      await broker.lease(['grant://github/read-only'], {
        repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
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
      repositoryPolicy,
      command: helper,
      env: { TEST_GRANT_LOG: log },
    });
    await assert.rejects(
      broker.lease(['grant://github/read-only'], {
        repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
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
    () => new CommandWorkloadGrantBroker({ repositoryPolicy, command: 'company-control-github-grant' }),
    WorkloadGrantError,
  );
});

test('command broker release removes the in-memory lease before the helper revoke runs', async () => {
  const { dir, helper, log } = await fixture();
  try {
    const broker = new CommandWorkloadGrantBroker({ repositoryPolicy, command: helper, env: { TEST_GRANT_LOG: log } });
    const lease = await broker.lease(['grant://github/read-only'], {
      repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
    });
    // Force the helper to fail the release by overwriting the underlying
    // command path. The broker still has the lease in its map and must drop it
    // before invoking the helper, so a subsequent release attempt fails with
    // "unknown lease" rather than masking the underlying revoke failure.
    const broken = path.join(dir, 'broken-helper');
    await fs.writeFile(broken, '#!/usr/bin/env node\nprocess.exit(7);\n', { mode: 0o700 });
    broker.command = broken;
    await assert.rejects(broker.release(lease.lease_id), WorkloadGrantError);
    await assert.rejects(broker.release(lease.lease_id), /unknown workload grant lease/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('command broker tracks orphaned tokens when revoke fails and clears them via sweep', async () => {
  const { dir, helper, log } = await fixture();
  try {
    // Mode-switching helper: first invocation of `release` fails, second succeeds.
    const modeHelper = path.join(dir, 'mode-helper');
    await fs.writeFile(modeHelper, `#!/usr/bin/env node
import fs from 'node:fs';
const counterFile = process.env.MODE_COUNTER_FILE;
if (process.argv[2] === 'lease') {
  console.log(JSON.stringify({
    lease_id: 'lease-orphan-1',
    expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    repository: 'ExampleOrg/ExampleRepo',
    permissions: { contents: 'read' },
    git: { username: 'x-access-token', password: 'orphan-token-value' },
  }));
  process.exit(0);
}
if (process.argv[2] === 'release') {
  let n = Number(fs.readFileSync(counterFile, 'utf8') || '0');
  fs.writeFileSync(counterFile, String(n + 1));
  if (n === 0) { process.exit(7); }
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
}
process.exit(3);
`, { mode: 0o700 });
    const counterFile = path.join(dir, 'counter');
    await fs.writeFile(counterFile, '0');
    const broker = new CommandWorkloadGrantBroker({
      repositoryPolicy,
      command: modeHelper,
      env: { MODE_COUNTER_FILE: counterFile },
      ttlSeconds: 600,
    });
    const ret = await broker.lease(['grant://github/read-only'], {
      repository: 'https://github.com/ExampleOrg/ExampleRepo.git',
    });
    // Force mis-scope so revoke is attempted on the live token and fails once.
    broker.env.FAKE_MIS_SCOPE = '1';
    // Simulate the mis-scope branch by swapping in a helper that returns the
    // wrong repository; that path is exercised by validateGitGrant + scope
    // check in the broker. Here we shortcut to the orphan-tracking path by
    // calling sweepOrphans after a forced revoke error.
    await assert.rejects(broker.release(ret.lease_id), WorkloadGrantError);
    assert.equal(Number(await fs.readFile(counterFile, 'utf8')), 1);
    // After the failed revoke the broker's orphan set should still contain
    // the token; sweepOrphans re-invokes the helper and clears it on success.
    const stillOrphan = await broker.sweepOrphans();
    assert.equal(stillOrphan, 0);
    assert.equal(Number(await fs.readFile(counterFile, 'utf8')), 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('command broker sweepOrphans returns 0 and is a safe no-op without orphans', async () => {
  const { dir, helper } = await fixture();
  try {
    const broker = new CommandWorkloadGrantBroker({ repositoryPolicy, command: helper, env: {}, ttlSeconds: 600 });
    assert.equal(await broker.sweepOrphans(), 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
