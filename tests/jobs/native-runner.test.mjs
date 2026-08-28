import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runWithCommanderd } from '../../packages/jobs/src/native-runner.js';

async function fakeCommanderd(cwd) {
  const file = path.join(cwd, 'fake-commanderd');
  await fs.writeFile(file, `#!/usr/bin/env node
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  process.stdout.write(JSON.stringify({
    snapshot: {
      device_id: input.device_id,
      session_id: input.session_id,
      job_id: input.job_id,
      pid: process.pid,
      pgid: process.pid,
      state: 'exited',
      exit_code: 0,
      signal: null,
      stdout: 'native-seam:' + (process.env.CHEF_NATIVE_RUNNER_SECRET || ''),
      stderr: '',
      stdout_cursor: 11,
      stderr_cursor: 0
    },
    wait_reason: 'exit',
    duration_ms: 7
  }));
});
`, { mode: 0o700 });
  return file;
}

test('native runner maps commanderd output into protocol v1 without leaking parent env', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-runner-'));
  process.env.CHEF_NATIVE_RUNNER_SECRET = 'must-not-inherit';
  try {
    const binary = await fakeCommanderd(cwd);
    const result = await runWithCommanderd({
      commanderdPath: binary,
      statePath: path.join(cwd, 'runtime.json'),
      prepared: {
        device_id: 'dev-native', session_id: 'ses-native', job_id: 'job-native',
        command: 'printf native-seam', cwd, env: { PATH: process.env.PATH || '' },
      },
      timeoutMs: 1000,
      host: 'dev-native',
    });
    assert.equal(result.protocol, 'chefgroep.commander.protocol.v1');
    assert.equal(result.status, 'exited');
    assert.equal(result.stdout, 'native-seam:');
    assert.equal(result.device_id, 'dev-native');
    assert.equal(result.session_id, 'ses-native');
    assert.equal(result.job_id, 'job-native');
    assert.equal(result.stdout_cursor, 11);
    assert.equal(result.stderr_cursor, 0);
  } finally {
    delete process.env.CHEF_NATIVE_RUNNER_SECRET;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native runner refuses an unpersisted runtime boundary', () => {
  assert.throws(
    () => runWithCommanderd({
      commanderdPath: '/missing',
      statePath: null,
      prepared: { command: 'true' },
    }),
    /persistent runtime state/,
  );
});

test('native runner sends SIGTERM before SIGKILL when commanderd overruns', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-overrun-'));
  const logFile = path.join(cwd, 'signals.log');
  const binary = path.join(cwd, 'fake-hang');
  await fs.writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const log = ${JSON.stringify(logFile)};
process.on('SIGTERM', () => { fs.appendFileSync(log, 'SIGTERM\\n'); });
setInterval(() => {}, 1e9);
process.stdin.resume();
`, { mode: 0o700 });
  try {
    await assert.rejects(
      () => runWithCommanderd({
        commanderdPath: binary,
        statePath: path.join(cwd, 'runtime.json'),
        prepared: {
          device_id: 'dev-overrun', session_id: 'ses-overrun', job_id: 'job-overrun',
          command: 'sleep 30', cwd, env: { PATH: process.env.PATH || '' },
        },
        timeoutMs: 50,
        host: 'dev-overrun',
      }),
      /commanderd run-json failed/,
    );
    const logged = await fs.readFile(logFile, 'utf8');
    assert.match(logged, /SIGTERM/);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
