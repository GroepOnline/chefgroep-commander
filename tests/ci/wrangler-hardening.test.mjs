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
