import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(runtime, args = []) {
  const health = { ok: runtime.status !== 'unhealthy', runtime };
  return spawnSync(process.execPath, ['deploy/linux/doctor-health.mjs', ...args], {
    input: JSON.stringify(health), encoding: 'utf8',
  });
}

function snapshot({ status = 'healthy', mode = 'native', jobsLost = 0, tasksLost = 0 } = {}) {
  return {
    status, execution_mode: mode,
    native: { configured: mode === 'native', available: mode === 'native' },
    persistence: {
      configured: true, runtime_ledger: 'ok', native_run_ledger: 'empty', native_task_ledger: 'empty',
    },
    runtime: { jobs_running: 0, jobs_lost: jobsLost, tasks_running: 0, tasks_lost: tasksLost },
    degraded_reasons: jobsLost + tasksLost ? ['lost_runtime_records'] : [],
  };
}

async function fakeBin(dir, name, body) {
  await fs.writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
}

async function runDoctor({ curlBody, curlStatus = 0, jobsDir, deviceId = 'dev-health' }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-doctor-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  await fs.mkdir(bin);
  await fs.mkdir(path.join(home, '.config/chefgroep-commander'), { recursive: true });
  await fakeBin(bin, 'systemctl', 'echo inactive');
  await fakeBin(bin, 'ss', "echo 'State Recv-Q Send-Q Local Address:Port'; echo 'LISTEN 0 0 127.0.0.1:18791'");
  await fakeBin(bin, 'pgrep', 'echo 4242 desktop-commander/dist/index.js');
  if (curlStatus === 0) {
    await fakeBin(bin, 'curl', `echo '${curlBody}'`);
  } else {
    await fakeBin(bin, 'curl', 'echo curl-failed >&2; exit 22');
  }
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    TMPDIR: os.tmpdir(),
    COMMANDER_HOST: '127.0.0.1',
    COMMANDER_PORT: '18791',
  };
  if (jobsDir) {
    env.COMMANDER_JOBS_DIR = jobsDir;
    env.COMMANDER_DEVICE_ID = deviceId;
    await fs.writeFile(path.join(home, '.config/chefgroep-commander/env'), [
      `COMMANDER_JOBS_DIR=${jobsDir}`,
      `COMMANDER_DEVICE_ID=${deviceId}`,
      'COMMANDER_HOST=127.0.0.1',
      'COMMANDER_PORT=18791',
      '',
    ].join('\n'));
  }
  const result = spawnSync('bash', ['deploy/linux/doctor.sh'], { encoding: 'utf8', env });
  return { root, result };
}

test('ordinary doctor permits visible compatibility degradation', () => {
  const result = run(snapshot({ status: 'degraded', mode: 'compatibility' }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runtime_status=degraded/);
  assert.match(result.stdout, /execution_mode=compatibility/);
  assert.match(result.stdout, /native_run_ledger=empty/);
});

test('cutover doctor requires native mode', () => {
  const result = run(snapshot({ status: 'degraded', mode: 'compatibility' }), ['--require-native']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cutover_health=not_ready/);
});

test('cutover doctor rejects lost records unless explicitly acknowledged', () => {
  const strict = run(snapshot({ status: 'degraded', jobsLost: 1 }), ['--require-native']);
  assert.equal(strict.status, 1);
  const acknowledged = run(snapshot({ status: 'degraded', jobsLost: 1 }), ['--require-native', '--allow-lost']);
  assert.equal(acknowledged.status, 0, acknowledged.stderr);
});

test('unhealthy runtime fails even outside cutover mode', () => {
  const result = run(snapshot({ status: 'unhealthy' }));
  assert.equal(result.status, 1);
});

test('doctor.sh still prints listen and vendor after a failing health gate', async () => {
  const curlBody = JSON.stringify({ ok: false, runtime: snapshot({ status: 'unhealthy' }) });
  const { root, result } = await runDoctor({ curlBody });
  try {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /listen=/);
    assert.match(result.stdout, /127\.0\.0\.1:18791/);
    assert.match(result.stdout, /vendor_desktop_commander=/);
    assert.match(result.stdout, /desktop-commander\/dist\/index\.js/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('offline doctor reads a corrupt ledger without a live gateway', async () => {
  const jobsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-doctor-ledger-'));
  await fs.writeFile(path.join(jobsDir, 'runtime.json'), '{broken');
  const offline = spawnSync(process.execPath, ['deploy/linux/doctor-health.mjs', '--offline'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMANDER_JOBS_DIR: jobsDir,
      COMMANDER_DEVICE_ID: 'dev-health',
    },
  });
  const { root, result } = await runDoctor({ curlStatus: 22, jobsDir, deviceId: 'dev-health' });
  try {
    assert.equal(offline.status, 1, offline.stderr);
    assert.match(offline.stdout, /health_source=offline/);
    assert.match(offline.stdout, /runtime_ledger=corrupt/);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /health=unavailable/);
    assert.match(result.stdout, /runtime_ledger=corrupt/);
    assert.match(result.stdout, /listen=/);
    assert.match(result.stdout, /vendor_desktop_commander=/);
  } finally {
    await fs.rm(jobsDir, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});
