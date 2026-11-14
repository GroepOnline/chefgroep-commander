import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';
import {
  Policy,
  PolicyDeniedError,
  QuotaLedger,
  WORKLOAD_KINDS,
  WORKLOAD_POLICY,
  parseWorkload,
  applyWorkloadPolicy,
} from '../../packages/policy/src/index.js';

test('workload kinds are a typed pair, not booleans', () => {
  assert.deepEqual([...WORKLOAD_KINDS], ['interactive', 'background']);
  assert.equal(parseWorkload({ kind: 'interactive', id: 'chat' }).kind, 'interactive');
  assert.equal(parseWorkload({ kind: 'foreground', id: 'chat' }).kind, 'interactive');
  assert.equal(parseWorkload({ kind: 'background', id: 'chronicle' }).kind, 'background');
  assert.equal(parseWorkload({ kind: 'autonomous', id: 'memory' }).kind, 'background');
  assert.equal(parseWorkload('background').kind, 'background');
});

test('omitted workload is interactive; unknown metadata fail-safes to background', () => {
  const omitted = parseWorkload(undefined);
  assert.equal(omitted.kind, 'interactive');
  assert.equal(omitted.source, 'omitted');

  const required = parseWorkload(undefined, { requireWorkload: true });
  assert.equal(required.kind, 'background');
  assert.equal(required.source, 'fail_safe');

  const unknown = parseWorkload({ kind: 'unknown', id: 'maybe-chat' });
  assert.equal(unknown.kind, 'background');
  assert.equal(unknown.source, 'fail_safe');
  assert.equal(unknown.id, 'maybe-chat');

  const undistinguished = parseWorkload({ distinguished: false, feature: 'continuity' });
  assert.equal(undistinguished.kind, 'background');
  assert.equal(undistinguished.id, 'continuity');

  const missingKind = parseWorkload({ id: 'job-1' });
  assert.equal(missingKind.kind, 'background');
});

test('legacy Policy.lease() stays interactive so existing budget tests keep their envelope', () => {
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    rateLimits: { execPerMinute: 3 },
    budgets: { wallTimeMs: 1_000, stepCount: 1 },
  });
  assert.equal(policy.workload.kind, 'interactive');
  assert.equal(policy.workload.source, 'omitted');
  const lease = policy.lease();
  assert.equal(lease.workload.kind, 'interactive');
  assert.equal(lease.rateLimits.execPerMinute, 3);
  assert.equal(lease.budgets.stepCount, 1);
  assert.equal(lease.budgets.wallTimeMs, 1_000);
});

test('same principal keeps id while background workload is a distinct provenance', () => {
  const principal = { id: 'joep', kind: 'human' };
  const interactive = Policy.sandboxed({
    principal,
    workload: { kind: 'interactive', id: 'chat' },
  });
  const background = interactive.lease({
    principal,
    workload: { kind: 'background', id: 'chronicle' },
  });
  assert.equal(interactive.principal.id, 'joep');
  assert.equal(background.principal.id, 'joep');
  assert.equal(interactive.workload.kind, 'interactive');
  assert.equal(background.workload.kind, 'background');
  assert.equal(interactive.workload.id, 'chat');
  assert.equal(background.workload.id, 'chronicle');
});

test('background does not inherit unbounded interactive budgets or trusted class', () => {
  const interactive = Policy.trusted({
    principal: { id: 'joep', kind: 'human' },
    capabilities: ['secrets.use:demo', 'screen.capture', 'system.service:restart:chef-*'],
  });
  assert.equal(interactive.class, 'trusted');
  assert.equal(interactive.rateLimits.execPerMinute, Infinity);
  assert.equal(interactive.budgets.wallTimeMs, null);
  assert.equal(interactive.budgets.stepCount, null);
  interactive.assertSecret('demo');
  interactive.assertScreenCapture();

  const background = interactive.lease({
    workload: { kind: 'background', id: 'chronicle' },
  });
  assert.equal(background.class, 'sandboxed');
  assert.equal(background.principal.id, 'joep');
  assert.notEqual(background.rateLimits.execPerMinute, Infinity);
  assert.equal(
    background.rateLimits.execPerMinute,
    WORKLOAD_POLICY.background.rateLimits.execPerMinute
  );
  assert.equal(background.budgets.wallTimeMs, WORKLOAD_POLICY.background.budgets.wallTimeMs);
  assert.equal(background.budgets.stepCount, WORKLOAD_POLICY.background.budgets.stepCount);
  assert.ok(background.budgets.stepCount < 50);
  assert.throws(() => background.assertSecret('demo'), PolicyDeniedError);
  assert.throws(() => background.assertScreenCapture(), PolicyDeniedError);
  assert.throws(() => background.assertService('restart:chef-foo'), PolicyDeniedError);
  assert.throws(() => background.assertNetwork('restricted'), PolicyDeniedError);
  background.assertExec();
});

test('requireWorkload without a kind fail-safes to the background envelope', () => {
  const interactive = Policy.forMcp({ principal: { id: 'chatgpt', kind: 'chatgpt' } });
  assert.equal(interactive.workload.kind, 'interactive');
  assert.equal(interactive.budgets.stepCount, 50);

  const safe = interactive.lease({ requireWorkload: true });
  assert.equal(safe.workload.kind, 'background');
  assert.equal(safe.workload.source, 'fail_safe');
  assert.equal(safe.budgets.stepCount, WORKLOAD_POLICY.background.budgets.stepCount);
  assert.ok(safe.rateLimits.execPerMinute < interactive.rateLimits.execPerMinute);
});

test('background identity does not silently upgrade to interactive', () => {
  const background = Policy.sandboxed({
    principal: { id: 'joep', kind: 'human' },
    workload: { kind: 'background', id: 'memory' },
  });
  const attempt = background.lease({ workload: { kind: 'interactive', id: 'chat' } });
  assert.equal(attempt.workload.kind, 'background');
  assert.equal(attempt.workload.source, 'fail_safe');
});

test('interactive and background rate limits are separate quota buckets', () => {
  const base = Policy.sandboxed({
    principal: { id: 'joep', kind: 'human' },
    rateLimits: { execPerMinute: 100 },
  });
  const cap = WORKLOAD_POLICY.background.rateLimits.execPerMinute;
  for (let i = 0; i < cap; i += 1) {
    base.lease({ workload: { kind: 'background', id: 'chronicle' } }).assertExec();
  }
  assert.throws(
    () => base.lease({ workload: { kind: 'background', id: 'chronicle' } }).assertExec(),
    (err) => err instanceof PolicyDeniedError && /rate limit/.test(err.message)
  );
  base.lease({ workload: { kind: 'interactive', id: 'chat' } }).assertExec();
});

test('quota ledger attributes allow and deny without secrets or terminal blobs', () => {
  let now = Date.parse('2026-09-12T17:00:00.000Z');
  const policy = Policy.sandboxed({
    principal: { id: 'joep', kind: 'human' },
    workload: { kind: 'background', id: 'chronicle' },
    rateLimits: { execPerMinute: 1 },
    now: () => now,
  });
  policy.assertExec();
  assert.throws(() => policy.assertExec(), PolicyDeniedError);

  const records = policy.quotaLedger.records();
  assert.equal(records.length, 2);
  assert.equal(records[0].decision, 'allow');
  assert.equal(records[1].decision, 'deny');
  assert.equal(records[1].reason, 'rate_limit');
  for (const rec of records) {
    assert.equal(rec.principal.id, 'joep');
    assert.equal(rec.principal.kind, 'human');
    assert.equal(rec.workload_kind, 'background');
    assert.equal(rec.feature, 'chronicle');
    assert.equal(rec.action, 'exec');
    assert.equal(rec.timestamp, '2026-09-12T17:00:00.000Z');
    assert.deepEqual(Object.keys(rec).sort(), [
      'action',
      'decision',
      'feature',
      'principal',
      'reason',
      'schema_version',
      'timestamp',
      'workload_kind',
    ]);
    const blob = JSON.stringify(rec);
    assert.equal(/TOKEN|PASSWORD|SECRET|stdout|stderr|process\.env/i.test(blob), false);
  }

  const leased = policy.lease({ workload: { kind: 'background', id: 'chronicle' } });
  assert.equal(leased.quotaLedger, policy.quotaLedger);
});

test('quota ledger drops unsanitary feature ids and extra payload keys', () => {
  const ledger = new QuotaLedger();
  ledger.record({
    principal: { id: 'joep', kind: 'human' },
    workload: { kind: 'background', id: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig=' },
    action: 'exec',
    decision: 'allow',
    env: { CHEF_FAKE_SERVICE_TOKEN: 'should-never-land' },
    stdout: 'rm -rf /',
    command: 'cat /etc/passwd',
  });
  const rec = ledger.records()[0];
  assert.equal(rec.feature, null);

  const credentialShapedIds = [
    'gh' + 'p_' + 'a'.repeat(36),
    's' + 'k-' + 'a'.repeat(24),
    'ey' + 'J' + 'a'.repeat(12) + '.' + 'b'.repeat(12) + '.' + 'c'.repeat(12),
    'job-' + 'ey' + 'J' + 'a'.repeat(12) + '.' + 'b'.repeat(12) + '.' + 'c'.repeat(12),
  ];
  for (const feature of credentialShapedIds) {
    const secretShaped = new QuotaLedger().record({
      principal: { id: 'joep', kind: 'human' },
      workload: { kind: 'background', id: feature },
      action: 'exec',
      decision: 'allow',
    });
    assert.equal(secretShaped.feature, null);
    assert.equal(JSON.stringify(secretShaped).includes(feature), false);
  }

  assert.equal(rec.env, undefined);
  assert.equal(rec.stdout, undefined);
  assert.equal(rec.command, undefined);
});

test('background MCP path still injects no daemon secrets and still requires secrets.use', async () => {
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  const policy = Policy.sandboxed({
    principal: { id: 'joep', kind: 'human' },
    workload: { kind: 'background', id: 'continuity' },
  });
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'che-191-wl-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    const rawEnv = supervisor.sessionStore.childEnv(session.session_id, {
      CHEF_FAKE_SERVICE_TOKEN: 'sneak',
    });
    const sealed = policy.sealEnvSync(rawEnv, []);
    assert.equal(sealed.CHEF_FAKE_SERVICE_TOKEN, undefined, 'daemon tokens never enter the child env');
    assert.throws(() => policy.assertSecret('demo'), PolicyDeniedError);
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-e', 'process.exit(0)'],
          timeoutMs: 5000,
        }),
      PolicyDeniedError,
      'background-class exec needs a delegated os-sandbox backend, never the in-process spawn',
    );
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
  }
});

test('applyWorkloadPolicy caps background class and leaves interactive unbounded', () => {
  const interactive = applyWorkloadPolicy('interactive', {
    class: 'trusted',
    rateLimits: { execPerMinute: Infinity, writePerMinute: Infinity, screenPerMinute: Infinity },
    budgets: { wallTimeMs: null, stepCount: null, captureFiles: null, captureBytes: null },
    capabilities: ['process.exec:trusted'],
  });
  assert.equal(interactive.class, 'trusted');
  assert.equal(interactive.rateLimits.execPerMinute, Infinity);
  assert.equal(interactive.budgets.wallTimeMs, null);

  const background = applyWorkloadPolicy('background', {
    class: 'trusted',
    rateLimits: { execPerMinute: Infinity, writePerMinute: Infinity, screenPerMinute: Infinity },
    budgets: { wallTimeMs: null, stepCount: null, captureFiles: null, captureBytes: null },
    capabilities: ['process.exec:trusted', 'secrets.use:demo'],
  });
  assert.equal(background.class, 'sandboxed');
  assert.equal(background.rateLimits.execPerMinute, WORKLOAD_POLICY.background.rateLimits.execPerMinute);
  assert.deepEqual(background.capabilities, ['process.exec:sandboxed']);
});

test('malformed numeric overrides cannot disable the background envelope', () => {
  const background = applyWorkloadPolicy('background', {
    class: 'sandboxed',
    rateLimits: { execPerMinute: Number.NaN, writePerMinute: 'nope', screenPerMinute: {} },
    budgets: { wallTimeMs: Number.NaN, stepCount: 'nope', captureFiles: {}, captureBytes: -1 },
    capabilities: ['process.exec:sandboxed'],
  });

  assert.deepEqual(background.rateLimits, WORKLOAD_POLICY.background.rateLimits);
  assert.deepEqual(background.budgets, WORKLOAD_POLICY.background.budgets);

  const policy = Policy.sandboxed({
    principal: { id: 'joep', kind: 'human' },
    workload: { kind: 'background', id: 'malformed-quotas' },
    rateLimits: { execPerMinute: Number.NaN },
    budgets: { stepCount: Number.NaN },
  });
  assert.equal(policy.rateLimits.execPerMinute, WORKLOAD_POLICY.background.rateLimits.execPerMinute);
  assert.equal(policy.budgets.stepCount, WORKLOAD_POLICY.background.budgets.stepCount);
});

test('rotating workload feature ids does not split a principal kind rate limit', () => {
  const principal = { id: 'joep', kind: 'human' };
  const policy = Policy.sandboxed({
    principal,
    workload: { kind: 'background', id: 'chronicle' },
    rateLimits: { execPerMinute: 1 },
  });
  const first = policy.lease({ principal, workload: { kind: 'background', id: 'feat-a' } });
  const second = policy.lease({ principal, workload: { kind: 'background', id: 'feat-b' } });
  first.consume('exec');
  assert.throws(() => second.consume('exec'), PolicyDeniedError);
  const last = policy.quotaLedger.records().at(-1);
  assert.equal(last.feature, 'feat-b');
  assert.equal(last.decision, 'deny');
});
