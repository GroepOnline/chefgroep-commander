// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { AffinityError, JobSupervisor, SessionStore, buildChildEnv } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

test('child env is allowlisted; overlay is explicit', () => {
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  try {
    const env = buildChildEnv({ MARKER: 'ok' });
    assert.equal(env.MARKER, 'ok');
    assert.equal(env.CHEF_FAKE_SERVICE_TOKEN, undefined);
    assert.ok(env.PATH);
  } finally {
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
  }
});

test('session store rejects non-object env overlays', () => {
  const device_id = newId('dev');
  const store = new SessionStore({ device_id, host: 'test' });

  assert.throws(
    () => store.open({ device_id, cwd: os.tmpdir(), envOverlay: 'TOKEN=oops' }),
    /envOverlay must be an object/,
  );

  const session = store.open({ device_id, cwd: os.tmpdir(), envOverlay: { MARKER: 'ok' } });
  assert.throws(
    () => store.childEnv(session.session_id, ['bad']),
    /extraOverlay must be an object/,
  );
});

test('spawned job does not inherit unrelated secrets', async () => {
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-env-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    const session = supervisor.openSession({
      device_id,
      cwd,
      envOverlay: { MARKER: 'ok' },
    });
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf %s "$MARKER:$CHEF_FAKE_SERVICE_TOKEN"',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(result.stdout, 'ok:');
  } finally {
    supervisor.dispose();
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('non-interactive jobs do not source login profiles', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-profile-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    await fs.writeFile(
      path.join(home, '.profile'),
      'export PROFILE_LEAK=from-profile\nprintf profile-loaded >&2\n',
    );
    const session = supervisor.openSession({
      device_id,
      cwd: home,
      envOverlay: { HOME: home },
    });
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      shell: '/bin/sh',
      command: 'printf %s "${PROFILE_LEAK:-clean}"',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(result.stdout, 'clean');
    assert.equal(result.stderr, '');
  } finally {
    supervisor.dispose();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('session cwd persists across commands on the same session', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-cwd-'));
  const nested = path.join(root, 'nested');
  await fs.mkdir(nested);
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    const session = supervisor.openSession({ device_id, cwd: root });
    const marker = '__CG_CWD__';
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: `cd ${nested}; pwd | sed "s|^|${marker}|"`,
      wait: 'exit',
      timeoutMs: 5000,
    });
    const pwdLine = result.stdout
      .trim()
      .split('\n')
      .reverse()
      .find((l) => l.startsWith(marker));
    supervisor.sessionStore.touchCwd(session.session_id, pwdLine.slice(marker.length));
    const second = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'pwd',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(path.resolve(second.result.stdout.trim()), path.resolve(nested));
  } finally {
    supervisor.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('session cannot be opened on another device_id', () => {
  const device_id = newId('dev');
  const other = newId('dev');
  const store = new SessionStore({ device_id, host: 'test' });
  const session = store.open({ device_id, cwd: os.tmpdir() });
  assert.throws(
    () => store.open({ device_id: other, session_id: session.session_id, cwd: os.tmpdir() }),
    AffinityError,
  );
  assert.throws(
    () => store.get({ device_id: other, session_id: session.session_id }),
    AffinityError,
  );
});
