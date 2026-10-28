// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { IsolatedSession, cleanEnv } from './lib/session.mjs';

test('persistent cwd survives a cd in the same session helper', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-cwd-'));
  const nested = path.join(root, 'nested');
  await fs.mkdir(nested);
  try {
    const s = new IsolatedSession({ cwd: root });
    await s.execKeepCwd(`cd ${nested}`);
    assert.equal(path.resolve(s.cwd), path.resolve(nested));
    const r = await s.run('pwd');
    assert.equal(path.resolve(r.stdout.trim()), path.resolve(nested));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('env overlay is explicit; unrelated service secrets are not inherited', async () => {
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  try {
    const env = cleanEnv({ MARKER: 'ok' });
    assert.equal(env.MARKER, 'ok');
    assert.equal(env.CHEF_FAKE_SERVICE_TOKEN, undefined);
    const s = new IsolatedSession({
      cwd: os.tmpdir(),
      envOverlay: { MARKER: 'ok' },
    });
    const r = await s.run('printf %s "$MARKER:$CHEF_FAKE_SERVICE_TOKEN"');
    assert.equal(r.stdout, 'ok:');
  } finally {
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
  }
});
