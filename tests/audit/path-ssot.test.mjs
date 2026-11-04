import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AuditConfigError,
  AuditStore,
  resolveAuditDbPath,
} from '../../packages/audit/src/index.js';

test('persistDir defaults the audit file to audit.sqlite', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-ssot-'));
  try {
    assert.equal(resolveAuditDbPath({ persistDir }), path.join(persistDir, 'audit.sqlite'));
    assert.equal(resolveAuditDbPath({ persistDir: null }), null);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('COMMANDER_AUDIT_PATH override wins when it is an isolated filesystem path', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-override-'));
  const override = path.join(persistDir, 'custom.sqlite');
  try {
    assert.equal(
      resolveAuditDbPath({ persistDir, env: { COMMANDER_AUDIT_PATH: override } }),
      path.join(await fs.realpath(persistDir), 'custom.sqlite')
    );
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('COMMANDER_AUDIT_PATH canonicalizes an isolated symlink before creating its file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-alias-'));
  try {
    const target = path.join(root, 'target');
    const alias = path.join(root, 'alias');
    await fs.mkdir(target);
    await fs.symlink(target, alias, 'dir');
    const override = path.join(alias, 'nested', 'audit.sqlite');
    const expected = path.join(await fs.realpath(target), 'nested', 'audit.sqlite');
    const resolved = resolveAuditDbPath({
      persistDir: root,
      env: { COMMANDER_AUDIT_PATH: override },
    });
    assert.equal(resolved, expected);
    await assert.rejects(fs.access(expected), { code: 'ENOENT' });
    const store = new AuditStore({ dir: path.dirname(override) });
    try {
      assert.equal(store.path, expected);
      await fs.access(expected);
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('COMMANDER_AUDIT_PATH=:memory: with persistDir is a config failure', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-memory-'));
  try {
    assert.throws(
      () => resolveAuditDbPath({ persistDir, env: { COMMANDER_AUDIT_PATH: ':memory:' } }),
      AuditConfigError
    );
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('COMMANDER_AUDIT_PATH=:memory: without persistDir stays in-memory for tests', () => {
  assert.equal(
    resolveAuditDbPath({ persistDir: null, env: { COMMANDER_AUDIT_PATH: ':memory:' } }),
    ':memory:'
  );
});

test('isolated-path refusal still applies to COMMANDER_AUDIT_PATH', () => {
  const banned = path.join(os.homedir(), '.claude-server-commander', 'audit.sqlite');
  assert.throws(
    () => resolveAuditDbPath({ persistDir: '/tmp/ok', env: { COMMANDER_AUDIT_PATH: banned } }),
    /refusing to write audit/
  );
});

test('opening AuditStore via resolved persistDir path creates the sqlite file', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-open-'));
  const dbPath = resolveAuditDbPath({ persistDir });
  const store = new AuditStore({ path: dbPath });
  try {
    const stat = await fs.stat(dbPath);
    assert.equal(stat.isFile(), true);
  } finally {
    store.close();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});
