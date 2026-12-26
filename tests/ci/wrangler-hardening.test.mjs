import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/ci/check-wrangler-hardening.mjs');

test('tracked mcp-cloudflare Wrangler manifest passes hardening check with exit 0', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /workers=1 drift=0 guard_violations=0 exit=0 OK/);
});

test('live mode treats loopback_only worker absence as clean and flags guard violations with exit 3', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-hardening-'));
  try {
    const emptyLive = join(dir, 'empty.json');
    writeFileSync(emptyLive, JSON.stringify({ workers: {} }), 'utf8');
    const ok = spawnSync(process.execPath, [SCRIPT, '--live', emptyLive, '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);

    const violatedLive = join(dir, 'violated.json');
    writeFileSync(
      violatedLive,
      JSON.stringify({
        workers: {
          'chefgroep-commander-mcp-cloudflare': {
            name: 'chefgroep-commander-mcp-cloudflare',
            workers_dev: true,
            preview_urls: false,
            observability: {
              enabled: false,
              redact_query_string: true,
              logs: { invocation_logs: false },
            },
          },
        },
      }),
      'utf8'
    );
    const guard = spawnSync(process.execPath, [SCRIPT, '--live', violatedLive, '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(guard.status, 3, guard.stdout + guard.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('live mode fails closed with exit 2 when workers is null or non-object instead of falling back to static mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-hardening-invalid-live-'));
  try {
    const cases = [
      { file: 'workers-null.json', content: JSON.stringify({ workers: null }) },
      { file: 'workers-array.json', content: JSON.stringify({ workers: [] }) },
      { file: 'workers-string.json', content: JSON.stringify({ workers: 'invalid' }) },
      { file: 'root-null.json', content: JSON.stringify(null) },
    ];
    for (const { file, content } of cases) {
      const livePath = join(dir, file);
      writeFileSync(livePath, content, 'utf8');
      const res = spawnSync(process.execPath, [SCRIPT, '--live', livePath, '--json'], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      assert.equal(res.status, 2, `${file}: expected exit 2, got ${res.status}\n${res.stdout}\n${res.stderr}`);
      assert.match(res.stderr, /check-wrangler-hardening: ERROR:/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('live mode distinguishes a direct worker map containing a worker named "workers" from a { workers } envelope', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-hardening-direct-workers-'));
  try {
    const makeWorkerPolicy = (name) => ({
      id: name,
      name,
      target: `packages/${name}/wrangler.jsonc`,
      deployment_status: 'deployed',
      settings: [
        { path: 'workers_dev', value: false, allowed: [false], guard: true, why: 'disable workers.dev' },
        { path: 'preview_urls', value: false, allowed: [false], guard: true, why: 'disable preview URLs' },
      ],
    });
    const policyPath = join(dir, 'policy.json');
    writeFileSync(
      policyPath,
      JSON.stringify({
        schema: 'chefgroep-cloudflare-workers-hardening/1.0',
        workers: [makeWorkerPolicy('workers'), makeWorkerPolicy('api')],
      }),
      'utf8'
    );

    const directMapPath = join(dir, 'direct-map.json');
    writeFileSync(
      directMapPath,
      JSON.stringify({
        workers: { name: 'workers', workers_dev: false, preview_urls: false },
        api: { name: 'api', workers_dev: false, preview_urls: false },
      }),
      'utf8'
    );
    const directOk = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', policyPath, '--live', directMapPath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(directOk.status, 0, directOk.stdout + directOk.stderr);

    const directViolationPath = join(dir, 'direct-map-violation.json');
    writeFileSync(
      directViolationPath,
      JSON.stringify({
        workers: { name: 'workers', workers_dev: false, preview_urls: false },
        api: { name: 'api', workers_dev: true, preview_urls: false },
      }),
      'utf8'
    );
    const directViolation = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', policyPath, '--live', directViolationPath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(directViolation.status, 3, directViolation.stdout + directViolation.stderr);
    const violationPayload = JSON.parse(directViolation.stdout);
    const apiReport = violationPayload.workers.find((w) => w.name === 'api');
    assert.equal(apiReport.findings[0].path, 'workers_dev');

    const singleWorkerPolicyPath = join(dir, 'single-policy.json');
    writeFileSync(
      singleWorkerPolicyPath,
      JSON.stringify({
        schema: 'chefgroep-cloudflare-workers-hardening/1.0',
        workers: [makeWorkerPolicy('workers')],
      }),
      'utf8'
    );
    const singleDirectPath = join(dir, 'single-direct.json');
    writeFileSync(
      singleDirectPath,
      JSON.stringify({
        workers: { name: 'workers', workers_dev: false, preview_urls: false },
      }),
      'utf8'
    );
    const singleDirectOk = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', singleWorkerPolicyPath, '--live', singleDirectPath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(singleDirectOk.status, 0, singleDirectOk.stdout + singleDirectOk.stderr);

    const envelopePath = join(dir, 'envelope.json');
    writeFileSync(
      envelopePath,
      JSON.stringify({
        schema: 'chefgroep-cloudflare-workers-live/1.0',
        workers: {
          workers: { name: 'workers', workers_dev: false, preview_urls: false },
          api: { name: 'api', workers_dev: false, preview_urls: false },
        },
      }),
      'utf8'
    );
    const envelopeOk = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', policyPath, '--live', envelopePath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(envelopeOk.status, 0, envelopeOk.stdout + envelopeOk.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('live mode unwraps raw.workers for schemaless envelopes with object-valued sibling fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-hardening-schemaless-envelope-'));
  try {
    const policyPath = join(dir, 'policy.json');
    writeFileSync(
      policyPath,
      JSON.stringify({
        schema: 'chefgroep-cloudflare-workers-hardening/1.0',
        workers: [
          {
            id: 'api',
            name: 'api',
            target: 'packages/api/wrangler.jsonc',
            deployment_status: 'deployed',
            settings: [
              { path: 'workers_dev', value: false, allowed: [false], guard: true, why: 'disable workers.dev' },
              { path: 'preview_urls', value: false, allowed: [false], guard: true, why: 'disable preview URLs' },
            ],
          },
        ],
      }),
      'utf8'
    );

    const envelopeOkPath = join(dir, 'envelope-metadata.json');
    writeFileSync(
      envelopeOkPath,
      JSON.stringify({
        metadata: { account_id: '3658edc5', fetched_at: '2026-12-26T00:00:00Z' },
        workers: {
          api: { name: 'api', workers_dev: false, preview_urls: false },
        },
      }),
      'utf8'
    );
    const okRes = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', policyPath, '--live', envelopeOkPath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);

    const envelopeViolationPath = join(dir, 'envelope-metadata-violation.json');
    writeFileSync(
      envelopeViolationPath,
      JSON.stringify({
        metadata: { account_id: '3658edc5' },
        workers: {
          api: { name: 'api', workers_dev: true, preview_urls: false },
        },
      }),
      'utf8'
    );
    const violationRes = spawnSync(
      process.execPath,
      [SCRIPT, '--policy', policyPath, '--live', envelopeViolationPath, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(violationRes.status, 3, violationRes.stdout + violationRes.stderr);
    const payload = JSON.parse(violationRes.stdout);
    assert.equal(payload.workers[0].findings[0].path, 'workers_dev');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('policy validation rejects unknown or malformed deployment_status instead of skipping missing-worker guard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-hardening-deployment-status-'));
  try {
    const emptyLivePath = join(dir, 'empty-live.json');
    writeFileSync(emptyLivePath, JSON.stringify({ workers: {} }), 'utf8');

    const invalidStatuses = ['deploed', 'live', '', null, 123];
    for (const badStatus of invalidStatuses) {
      const policyPath = join(dir, `policy-invalid-${String(badStatus)}.json`);
      writeFileSync(
        policyPath,
        JSON.stringify({
          schema: 'chefgroep-cloudflare-workers-hardening/1.0',
          workers: [
            {
              id: 'api',
              name: 'api',
              target: 'packages/api/wrangler.jsonc',
              deployment_status: badStatus,
              settings: [
                { path: 'workers_dev', value: false, allowed: [false], guard: true, why: 'disable workers.dev' },
              ],
            },
          ],
        }),
        'utf8'
      );
      const liveRes = spawnSync(
        process.execPath,
        [SCRIPT, '--policy', policyPath, '--live', emptyLivePath, '--json'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      assert.equal(
        liveRes.status,
        2,
        `expected exit 2 for deployment_status=${JSON.stringify(badStatus)}, got ${liveRes.status}\n${liveRes.stdout}\n${liveRes.stderr}`
      );
      assert.match(liveRes.stderr, /invalid deployment_status/);

      const staticRes = spawnSync(
        process.execPath,
        [SCRIPT, '--policy', policyPath, '--check', '--json'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      assert.equal(
        staticRes.status,
        2,
        `expected static exit 2 for deployment_status=${JSON.stringify(badStatus)}, got ${staticRes.status}`
      );
      assert.match(staticRes.stderr, /invalid deployment_status/);
    }

    for (const validNonDeployed of ['planned', 'disabled', 'archived', 'loopback_only']) {
      const policyPath = join(dir, `policy-${validNonDeployed}.json`);
      writeFileSync(
        policyPath,
        JSON.stringify({
          schema: 'chefgroep-cloudflare-workers-hardening/1.0',
          workers: [
            {
              id: 'api',
              name: 'api',
              target: 'packages/api/wrangler.jsonc',
              deployment_status: validNonDeployed,
              settings: [
                { path: 'workers_dev', value: false, allowed: [false], guard: true, why: 'disable workers.dev' },
              ],
            },
          ],
        }),
        'utf8'
      );
      const okRes = spawnSync(
        process.execPath,
        [SCRIPT, '--policy', policyPath, '--live', emptyLivePath, '--json'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      assert.equal(okRes.status, 0, `${validNonDeployed}: ${okRes.stdout}\n${okRes.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
