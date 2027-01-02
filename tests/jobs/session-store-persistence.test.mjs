import assert from 'node:assert/strict';
import syncFs from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor, SessionStore } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

test('unchanged SessionStore.open and touchCwd perform zero filesystem writes', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-dirty-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-cwd-'));
  const deviceId = newId('dev');
  const store = new SessionStore({ device_id: deviceId, host: 'test', persistDir });

  const originalWriteFileSync = syncFs.writeFileSync;
  const originalRenameSync = syncFs.renameSync;
  const originalWriteFileAsync = fs.writeFile;

  try {
    const session = store.open({
      device_id: deviceId,
      cwd,
      envOverlay: { MARKER: 'v1', SECOND: 'v2' },
    });
    await store.flush();

    let syncWrites = 0;
    let syncRenames = 0;
    let asyncWrites = 0;
    syncFs.writeFileSync = function writeFileSync(...args) {
      syncWrites += 1;
      return originalWriteFileSync.apply(this, args);
    };
    syncFs.renameSync = function renameSync(...args) {
      syncRenames += 1;
      return originalRenameSync.apply(this, args);
    };
    fs.writeFile = function writeFile(...args) {
      asyncWrites += 1;
      return originalWriteFileAsync.apply(this, args);
    };

    // Unchanged open with empty envOverlay
    store.open({ device_id: deviceId, session_id: session.session_id, cwd });
    // Unchanged open with identical envOverlay subset
    store.open({
      device_id: deviceId,
      session_id: session.session_id,
      cwd,
      envOverlay: { MARKER: 'v1' },
    });
    // Unchanged open with omitted cwd
    store.open({ device_id: deviceId, session_id: session.session_id });
    // Unchanged touchCwd
    assert.equal(store.touchCwd(session.session_id, cwd), true);

    await store.flush();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(syncWrites, 0, 'unchanged open/touchCwd must not call fs.writeFileSync');
    assert.equal(syncRenames, 0, 'unchanged open/touchCwd must not call fs.renameSync');
    assert.equal(asyncWrites, 0, 'unchanged open/touchCwd must not call fsp.writeFile');
  } finally {
    syncFs.writeFileSync = originalWriteFileSync;
    syncFs.renameSync = originalRenameSync;
    fs.writeFile = originalWriteFileAsync;
    store.flushSync({ close: true });
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('burst mutations coalesce into one async compact-JSON atomic write with mode 0600', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-coalesce-'));
  const cwdA = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-cwda-'));
  const cwdB = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-cwdb-'));
  const deviceId = newId('dev');
  const store = new SessionStore({ device_id: deviceId, host: 'test', persistDir });

  const originalWriteFileSync = syncFs.writeFileSync;
  const originalWriteFileAsync = fs.writeFile;
  let syncWrites = 0;
  const asyncWritePaths = [];

  syncFs.writeFileSync = function writeFileSync(...args) {
    syncWrites += 1;
    return originalWriteFileSync.apply(this, args);
  };
  fs.writeFile = function writeFile(filePath, ...rest) {
    asyncWritePaths.push(String(filePath));
    return originalWriteFileAsync.call(this, filePath, ...rest);
  };

  try {
    const s1 = store.open({ device_id: deviceId, cwd: cwdA, envOverlay: { ONE: '1' } });
    const s2 = store.open({ device_id: deviceId, cwd: cwdA, envOverlay: { TWO: '2' } });
    store.open({
      device_id: deviceId,
      session_id: s1.session_id,
      cwd: cwdB,
      envOverlay: { ONE: '1b' },
    });
    store.touchCwd(s2.session_id, cwdB);

    assert.equal(syncWrites, 0, 'open/touchCwd must not block on fs.writeFileSync');

    await store.flush();

    assert.equal(asyncWritePaths.length, 1, 'same-turn mutations should coalesce into one write');
    assert.match(
      path.basename(asyncWritePaths[0]),
      /^sessions\.json\.tmp-\d+-\d+-/,
      'temp file should use unique per-write naming',
    );

    const filePath = path.join(persistDir, 'sessions.json');
    const raw = await fs.readFile(filePath, 'utf8');
    assert.equal(raw.includes('\n  '), false, 'sessions.json should be compact JSON');
    const stat = await fs.stat(filePath);
    assert.equal(stat.mode & 0o777, 0o600, 'sessions.json should keep 0600 permissions');

    const parsed = JSON.parse(raw);
    assert.equal(parsed.device_id, deviceId);
    assert.equal(parsed.host, 'test');
    assert.equal(parsed.sessions[s1.session_id].cwd, cwdB);
    assert.equal(parsed.sessions[s1.session_id].env_overlay.ONE, '1b');
    assert.equal(parsed.sessions[s2.session_id].cwd, cwdB);
    assert.equal(parsed.sessions[s2.session_id].env_overlay.TWO, '2');
  } finally {
    syncFs.writeFileSync = originalWriteFileSync;
    fs.writeFile = originalWriteFileAsync;
    store.flushSync({ close: true });
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwdA, { recursive: true, force: true });
    await fs.rm(cwdB, { recursive: true, force: true });
  }
});

test('SessionStore enforces maxSessions LRU bound in memory and on disk', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-lru-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-lru-cwd-'));
  const deviceId = newId('dev');
  const store = new SessionStore({ device_id: deviceId, host: 'test', persistDir, maxSessions: 3 });

  try {
    const s1 = store.open({ device_id: deviceId, session_id: 'ses_one', cwd });
    const s2 = store.open({ device_id: deviceId, session_id: 'ses_two', cwd });
    const s3 = store.open({ device_id: deviceId, session_id: 'ses_three', cwd });

    // Access s1 so s2 becomes the least-recently-used session.
    assert.ok(store.get({ device_id: deviceId, session_id: s1.session_id }));

    const s4 = store.open({ device_id: deviceId, session_id: 'ses_four', cwd });
    assert.equal(store.sessions.size, 3);
    assert.equal(store.get({ device_id: deviceId, session_id: s2.session_id }), null);
    assert.ok(store.get({ device_id: deviceId, session_id: s1.session_id }));
    assert.ok(store.get({ device_id: deviceId, session_id: s3.session_id }));
    assert.ok(store.get({ device_id: deviceId, session_id: s4.session_id }));

    await store.flush();

    const parsed = JSON.parse(await fs.readFile(path.join(persistDir, 'sessions.json'), 'utf8'));
    assert.equal(Object.keys(parsed.sessions).length, 3);
    assert.equal(parsed.sessions[s2.session_id], undefined);
    assert.ok(parsed.sessions[s1.session_id]);
    assert.ok(parsed.sessions[s3.session_id]);
    assert.ok(parsed.sessions[s4.session_id]);
  } finally {
    store.flushSync({ close: true });
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('SessionStore evicts expired sessions when ttlMs is configured', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-ttl-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-ttl-cwd-'));
  const deviceId = newId('dev');
  let clock = 1_000_000;
  const store = new SessionStore({
    device_id: deviceId,
    host: 'test',
    persistDir,
    ttlMs: 1000,
    now: () => clock,
  });

  try {
    const s1 = store.open({ device_id: deviceId, session_id: 'ses_old', cwd });
    clock += 600;
    const s2 = store.open({ device_id: deviceId, session_id: 'ses_fresh', cwd });
    clock += 600;

    // s1 is 1200ms old (> 1000ms ttlMs); s2 is 600ms old (still valid).
    assert.equal(store.get({ device_id: deviceId, session_id: s1.session_id }), null);
    assert.ok(store.get({ device_id: deviceId, session_id: s2.session_id }));

    // Opening s3 triggers eviction and persists only non-expired sessions.
    store.open({ device_id: deviceId, session_id: 'ses_newest', cwd });
    await store.flush();

    const parsed = JSON.parse(await fs.readFile(path.join(persistDir, 'sessions.json'), 'utf8'));
    assert.equal(parsed.sessions[s1.session_id], undefined);
    assert.ok(parsed.sessions[s2.session_id]);
    assert.ok(parsed.sessions.ses_newest);
  } finally {
    store.flushSync({ close: true });
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('JobSupervisor.dispose drains pending session writes synchronously', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-dispose-'));
  const cwd1 = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-dcwd1-'));
  const cwd2 = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-dcwd2-'));
  const deviceId = newId('dev');

  try {
    const supervisor = new JobSupervisor({ device_id: deviceId, host: 'test', persistDir });
    const session = supervisor.openSession({
      device_id: deviceId,
      cwd: cwd1,
      envOverlay: { SECRET_MARKER: 'persisted-on-dispose' },
    });
    supervisor.sessionStore.touchCwd(session.session_id, cwd2);

    // Dispose immediately in the same tick without awaiting async flush.
    supervisor.dispose();

    const onDisk = JSON.parse(await fs.readFile(path.join(persistDir, 'sessions.json'), 'utf8'));
    assert.equal(path.resolve(onDisk.sessions[session.session_id].cwd), path.resolve(cwd2));
    assert.equal(onDisk.sessions[session.session_id].env_overlay.SECRET_MARKER, 'persisted-on-dispose');

    const reloaded = new SessionStore({ device_id: deviceId, host: 'test', persistDir });
    const restored = reloaded.get({ device_id: deviceId, session_id: session.session_id });
    assert.ok(restored, 'session must be restored after synchronous dispose');
    assert.equal(path.resolve(restored.cwd), path.resolve(cwd2));
    assert.equal(restored.env_overlay.SECRET_MARKER, 'persisted-on-dispose');
    assert.equal(reloaded.protocolView(session.session_id).env_overlay, undefined);
    assert.deepEqual(reloaded.protocolView(session.session_id).env_keys, ['SECRET_MARKER']);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd1, { recursive: true, force: true });
    await fs.rm(cwd2, { recursive: true, force: true });
  }
});

test('flushSync supersedes an in-flight async write without stale overwrite', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-race-'));
  const cwd1 = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-rcwd1-'));
  const cwd2 = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-session-rcwd2-'));
  const deviceId = newId('dev');
  const store = new SessionStore({ device_id: deviceId, host: 'test', persistDir });

  const originalWriteFileAsync = fs.writeFile;
  let releaseFirstWrite;
  let firstWriteStarted;
  const firstWriteGate = new Promise((resolve) => {
    firstWriteStarted = resolve;
  });
  let intercepted = false;

  fs.writeFile = async function writeFile(...args) {
    if (!intercepted) {
      intercepted = true;
      firstWriteStarted();
      await new Promise((resolve) => {
        releaseFirstWrite = resolve;
      });
    }
    return originalWriteFileAsync.apply(this, args);
  };

  try {
    const session = store.open({ device_id: deviceId, cwd: cwd1, envOverlay: { VER: '1' } });
    await firstWriteGate;

    // Mutate and flushSync while the first async write is still in-flight.
    store.open({
      device_id: deviceId,
      session_id: session.session_id,
      cwd: cwd2,
      envOverlay: { VER: '2' },
    });
    store.flushSync();

    // Let the superseded async write resume and complete cleanup.
    releaseFirstWrite();
    await store.flush();

    const reloaded = new SessionStore({ device_id: deviceId, host: 'test', persistDir });
    const restored = reloaded.get({ device_id: deviceId, session_id: session.session_id });
    assert.equal(path.resolve(restored.cwd), path.resolve(cwd2));
    assert.equal(restored.env_overlay.VER, '2');

    const entries = await fs.readdir(persistDir);
    assert.deepEqual(entries, ['sessions.json'], 'no temporary files should remain');
  } finally {
    fs.writeFile = originalWriteFileAsync;
    store.flushSync({ close: true });
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd1, { recursive: true, force: true });
    await fs.rm(cwd2, { recursive: true, force: true });
  }
});
