import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflowPath = path.join(root, '.github/workflows/cache-cleanup.yml');
const workflowText = fs.readFileSync(workflowPath, 'utf8');
const workflow = parse(workflowText);

function writeMockCurl(tmpDir) {
  const curlBin = path.join(tmpDir, 'curl');
  const script = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    "method='GET'",
    "out_file=''",
    "hdr_file=''",
    "write_out=''",
    "config_file=''",
    "http11='0'",
    "url=''",
    'argv_dump="$*"',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in',
    '    -H|--header) echo "FORBIDDEN_HEADER_ARG:$2" >&2; exit 99 ;;',
    "    --http1.1) http11='1'; shift ;;",
    '    -X|--request) method="$2"; shift 2 ;;',
    '    -o|--output) out_file="$2"; shift 2 ;;',
    '    -D|--dump-header) hdr_file="$2"; shift 2 ;;',
    '    -w|--write-out) write_out="$2"; shift 2 ;;',
    '    -K|--config) config_file="$2"; shift 2 ;;',
    '    --connect-timeout|--max-time) shift 2 ;;',
    '    -sS|-s|-S) shift ;;',
    '    http://*|https://*) url="$1"; shift ;;',
    '    *) shift ;;',
    '  esac',
    'done',
    'if [ "$http11" != "1" ]; then',
    '  echo "EXPECTED_HTTP11_FLAG" >&2',
    '  exit 97',
    'fi',
    'if [ "$config_file" != "-" ]; then',
    '  echo "EXPECTED_STDIN_CONFIG" >&2',
    '  exit 98',
    'fi',
    'cfg="$(cat)"',
    'printf "%s %s\\n" "$method" "$url" >> "$CURL_LOG"',
    'printf "ARGV:%s\\nCFG:%s\\n---\\n" "$argv_dump" "$cfg" >> "$CURL_AUDIT"',
    'status="200"',
    'body="{}"',
    'headers="HTTP/1.1 200 OK\\r\\ncontent-type: application/json\\r\\n\\r\\n"',
    'if [ "$method" = "DELETE" ]; then',
    '  status="204"',
    '  body=""',
    '  headers="HTTP/1.1 204 No Content\\r\\n\\r\\n"',
    '  if [ -n "${CURL_404_ID:-}" ] && [[ "$url" == */caches/"$CURL_404_ID" ]]; then',
    '    status="404"',
    '    body="{\\"message\\":\\"Not Found\\"}"',
    '  fi',
    'elif [ -n "${CURL_RESPONSES_DIR:-}" ]; then',
    '  page="1"',
    "  page_re='[?&]page=([0-9]+)'",
    '  if [[ "$url" =~ $page_re ]]; then page="${BASH_REMATCH[1]}"; fi',
    '  key="default"',
    '  if [[ "$url" == *refs%2Fpull%2F412%2Fmerge* ]]; then key="merge";',
    '  elif [[ "$url" == *refs%2Fpull%2F412%2Fhead* ]]; then key="head";',
    '  elif [[ "$url" == *refs%2Fheads%2Ffeat%2Fcache-cleanup* ]]; then key="branch";',
    '  elif [[ "$url" == *refs%2Fheads%2Fmain* ]]; then key="main"; fi',
    '  resp_file="${CURL_RESPONSES_DIR}/${key}-p${page}.json"',
    '  hdr_src="${CURL_RESPONSES_DIR}/${key}-p${page}.headers"',
    '  if [ -f "$resp_file" ]; then body="$(cat "$resp_file")"; else body="{\\"actions_caches\\":[]}"; fi',
    '  if [ -f "$hdr_src" ]; then headers="$(cat "$hdr_src")"; fi',
    'fi',
    'if [ -n "$hdr_file" ]; then printf "%b" "$headers" > "$hdr_file"; fi',
    'if [ -n "$out_file" ]; then printf "%s" "$body" > "$out_file"; fi',
    'if [ "$write_out" = "%{http_code}" ]; then printf "%s" "$status"; fi',
    '',
  ].join('\n');
  fs.writeFileSync(curlBin, script, { mode: 0o755 });
  return curlBin;
}

test('cache-cleanup workflow declares required triggers, runners, permissions, concurrency, and guards', () => {
  assert.deepEqual(workflow.on.pull_request.types, ['closed']);
  assert.ok(Array.isArray(workflow.on.schedule) && workflow.on.schedule.length === 1);
  assert.equal(workflow.on.workflow_dispatch.inputs.max_gb.default, '6');
  assert.deepEqual(workflow.permissions, {});
  assert.match(workflow.concurrency.group, /^actions-cache-cleanup-/);
  assert.equal(workflow.concurrency['cancel-in-progress'], false);

  const prJob = workflow.jobs['cleanup-pr-caches'];
  const pruneJob = workflow.jobs['prune-stale-caches'];
  assert.equal(
    prJob.if,
    "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository"
  );
  assert.equal(pruneJob.if, "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");

  for (const job of [prJob, pruneJob]) {
    assert.deepEqual(job['runs-on'], {
      group: 'chefgroep-ci-ephemeral',
      labels: 'chefgroep-ci-oci',
    });
    assert.equal(job['timeout-minutes'], 10);
    assert.deepEqual(job.permissions, {
      actions: 'write',
      'pull-requests': 'read',
    });
  }
  assert.doesNotMatch(workflowText, /\bcommander-ci-ephemeral\b/);
  assert.doesNotMatch(workflowText, /\bubuntu-latest\b/);
});

test('cache-cleanup scripts use curl --http1.1 --config -, jq, Link pagination, and no gh CLI or -H flags', () => {
  const prScript = workflow.jobs['cleanup-pr-caches'].steps[0].run;
  const pruneScript = workflow.jobs['prune-stale-caches'].steps[0].run;
  for (const script of [prScript, pruneScript]) {
    assert.doesNotMatch(script, /\$\{\{/);
    assert.doesNotMatch(script, /(?:^|[^A-Za-z0-9_.-])gh\s+(?:api|pr|release|run|cache|auth|repo)\b/m);
    assert.doesNotMatch(script, /\bcurl\b[^\n]*(?:-H|--header)\b/);
    assert.match(script, /curl --http1\.1 --config -/);
    assert.match(script, /--dump-header/);
    assert.match(script, /rel="next"/);
    assert.match(script, /Accept: application\/vnd\.github\+json/);
    assert.match(script, /X-GitHub-Api-Version: 2022-11-28/);
  }
  assert.match(prScript, /jq -rn --arg ref "\$ref" '\$ref \| @uri'/);
});

test('cleanup-pr-caches paginates via Link, handles 404, protects main, and rejects off-origin Link', (t) => {
  const script = workflow.jobs['cleanup-pr-caches'].steps[0].run;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cache-pr-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  writeMockCurl(tmpDir);
  const logFile = path.join(tmpDir, 'curl.log');
  const auditFile = path.join(tmpDir, 'curl.audit');

  fs.writeFileSync(
    path.join(tmpDir, 'merge-p1.json'),
    JSON.stringify({ actions_caches: [{ id: 1001 }] })
  );
  fs.writeFileSync(
    path.join(tmpDir, 'merge-p1.headers'),
    'HTTP/1.1 200 OK\r\n' +
      'Link: <https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches' +
      '?ref=refs%2Fpull%2F412%2Fmerge&per_page=100&page=2>; rel="next"\r\n\r\n'
  );
  fs.writeFileSync(
    path.join(tmpDir, 'merge-p2.json'),
    JSON.stringify({ actions_caches: [{ id: 1002 }] })
  );
  fs.writeFileSync(
    path.join(tmpDir, 'head-p1.json'),
    JSON.stringify({ actions_caches: [{ id: 1003 }] })
  );
  fs.writeFileSync(
    path.join(tmpDir, 'branch-p1.json'),
    JSON.stringify({ actions_caches: [{ id: 1004 }] })
  );
  fs.writeFileSync(
    path.join(tmpDir, 'main-p1.json'),
    JSON.stringify({ actions_caches: [{ id: 9999 }] })
  );

  const baseEnv = {
    ...process.env,
    PATH: `${tmpDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    GITHUB_TOKEN: 'mock-token-value',
    CURL_LOG: logFile,
    CURL_AUDIT: auditFile,
    CURL_RESPONSES_DIR: tmpDir,
    REPO: 'GroepOnline/chefgroep-commander',
    PR_NUMBER: '412',
    DEFAULT_BRANCH: 'main',
  };

  const res = spawnSync('bash', [], {
    input: script,
    encoding: 'utf8',
    env: { ...baseEnv, HEAD_REF: 'feat/cache-cleanup', CURL_404_ID: '1003' },
    timeout: 15000,
  });
  assert.equal(res.status, 0, res.stderr);
  const logText = fs.readFileSync(logFile, 'utf8');
  assert.match(
    logText,
    /GET https:\/\/api\.github\.com\/repos\/GroepOnline\/chefgroep-commander\/actions\/caches\?ref=refs%2Fpull%2F412%2Fmerge&per_page=100\n/
  );
  assert.match(
    logText,
    /GET https:\/\/api\.github\.com\/repos\/GroepOnline\/chefgroep-commander\/actions\/caches\?ref=refs%2Fpull%2F412%2Fmerge&per_page=100&page=2\n/
  );
  for (const cid of ['1001', '1002', '1003', '1004']) {
    assert.ok(
      logText.includes(
        `DELETE https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches/${cid}`
      )
    );
  }
  assert.match(res.stdout, /Cache 1003 already absent \(404\)/);

  const auditText = fs.readFileSync(auditFile, 'utf8');
  assert.doesNotMatch(auditText, /ARGV:.*mock-token-value/);
  assert.ok(auditText.includes(`Authorization: ${'Bearer'} mock-token-value`));

  fs.writeFileSync(logFile, '');
  const mainRes = spawnSync('bash', [], {
    input: script,
    encoding: 'utf8',
    env: { ...baseEnv, HEAD_REF: 'main' },
    timeout: 15000,
  });
  assert.equal(mainRes.status, 0, mainRes.stderr);
  const mainLog = fs.readFileSync(logFile, 'utf8');
  assert.ok(!mainLog.includes('refs%2Fheads%2Fmain'));
  assert.ok(!mainLog.includes('caches/9999'));

  fs.writeFileSync(
    path.join(tmpDir, 'merge-p1.headers'),
    'HTTP/1.1 200 OK\r\nlink: <https://evil.example/caches?page=2>; rel="next"\r\n\r\n'
  );
  const badLink = spawnSync('bash', [], {
    input: script,
    encoding: 'utf8',
    env: { ...baseEnv, HEAD_REF: 'feat/cache-cleanup' },
    timeout: 15000,
  });
  assert.equal(badLink.status, 1);
  assert.match(badLink.stderr, /refusing unexpected pagination Link URL/);
});

test('prune-stale-caches paginates via Link, deduplicates default branch, and enforces MAX_GB cap', (t) => {
  const script = workflow.jobs['prune-stale-caches'].steps[0].run;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cache-prune-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  writeMockCurl(tmpDir);
  const logFile = path.join(tmpDir, 'curl.log');
  const auditFile = path.join(tmpDir, 'curl.audit');

  const page1 = [
    {
      id: 201,
      ref: 'refs/heads/main',
      key: 'setup-node-linux-x64-npm-a1b2c3d4e5f67890123456789012345678901234567890123456789012345678',
      created_at: '2026-12-30T01:00:00Z',
      last_accessed_at: '2026-12-30T01:00:00Z',
      size_in_bytes: 1000,
    },
    {
      id: 202,
      ref: 'refs/pull/42/merge',
      key: 'stale-pr-cache',
      created_at: '2020-01-01T00:00:00Z',
      last_accessed_at: '2020-01-01T00:00:00Z',
      size_in_bytes: 1000,
    },
  ];
  const page2 = [
    {
      id: 203,
      ref: 'refs/heads/main',
      key: 'setup-node-linux-x64-npm-f0e1d2c3b4a5968778695a4b3c2d1e0f1234567890abcdef1234567890abcdef',
      created_at: '2026-12-30T02:00:00Z',
      last_accessed_at: '2026-12-30T02:00:00Z',
      size_in_bytes: 1000,
    },
  ];

  fs.writeFileSync(path.join(tmpDir, 'default-p1.json'), JSON.stringify({ actions_caches: page1 }));
  fs.writeFileSync(
    path.join(tmpDir, 'default-p1.headers'),
    'HTTP/1.1 200 OK\r\n' +
      'link: <https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches' +
      '?per_page=100&page=2>; rel="next"\r\n\r\n'
  );
  fs.writeFileSync(path.join(tmpDir, 'default-p2.json'), JSON.stringify({ actions_caches: page2 }));

  const baseEnv = {
    ...process.env,
    PATH: `${tmpDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    GITHUB_TOKEN: 'mock-token-value',
    CURL_LOG: logFile,
    CURL_AUDIT: auditFile,
    CURL_RESPONSES_DIR: tmpDir,
    REPO: 'GroepOnline/chefgroep-commander',
    DEFAULT_BRANCH: 'main',
  };

  const res = spawnSync('bash', [], {
    input: script,
    encoding: 'utf8',
    env: { ...baseEnv, MAX_GB: '6' },
    timeout: 15000,
  });
  assert.equal(res.status, 0, res.stderr);
  const logText = fs.readFileSync(logFile, 'utf8');
  assert.ok(
    logText.includes(
      'GET https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches?per_page=100&page=2'
    )
  );
  assert.ok(
    logText.includes(
      'DELETE https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches/201'
    )
  );
  assert.ok(
    logText.includes(
      'DELETE https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches/202'
    )
  );
  assert.ok(
    !logText.includes(
      'DELETE https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches/203'
    )
  );

  fs.writeFileSync(logFile, '');
  const capRes = spawnSync('bash', [], {
    input: script,
    encoding: 'utf8',
    env: { ...baseEnv, MAX_GB: '0' },
    timeout: 15000,
  });
  assert.equal(capRes.status, 0, capRes.stderr);
  assert.ok(
    fs
      .readFileSync(logFile, 'utf8')
      .includes(
        'DELETE https://api.github.com/repos/GroepOnline/chefgroep-commander/actions/caches/203'
      )
  );
  assert.match(capRes.stdout, /Remaining: 0 caches \(0 bytes\)/);
});
