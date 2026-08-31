import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuditConfigError } from '../../packages/audit/src/index.js';
import { resetSharedSupervisorForTests } from '../../packages/jobs/src/index.js';
import { decodeRunResult } from '../../packages/protocol/src/index.js';
import {
  CompatIdentityError,
  getCompatAuditStore,
  getCompatIdentity,
  resetCompatProtocolForTests,
  wrapFileEdit,
  wrapFileWrite,
  wrapSnapshotRevert,
} from '../../packages/mcp-compat/src/protocol-adapter.js';

const TEST_DEVICE = 'dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TEST_SESSION = 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function withDevice(fn) {
  const previousDevice = process.env.COMMANDER_DEVICE_ID;
  const previousSession = process.env.COMMANDER_SESSION_ID;
  process.env.COMMANDER_DEVICE_ID = TEST_DEVICE;
  process.env.COMMANDER_SESSION_ID = TEST_SESSION;
  try {
    return fn();
  } finally {
    if (previousDevice === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previousDevice;
    if (previousSession === undefined) delete process.env.COMMANDER_SESSION_ID;
    else process.env.COMMANDER_SESSION_ID = previousSession;
  }
}

test('wrapFileWrite without snapshot_id stays null (CHE-163 seam)', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  withDevice(() => {
    try {
      const mcp = wrapFileWrite({ path: '/tmp/note.txt', mode: 'rewrite', cwd: '/tmp', host: 'test' });
      const result = decodeRunResult(mcp.structuredContent);
      assert.equal(result.snapshot_id, null);
      assert.equal(result.files_changed[0].path, '/tmp/note.txt');
      assert.equal(result.device_id, TEST_DEVICE);
    } finally {
      if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
      else process.env.COMMANDER_AUDIT_PATH = previous;
      resetCompatProtocolForTests();
    }
  });
});

test('successful mutation wrapper carries non-null snapshot_id and files_changed hash', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  withDevice(() => {
    try {
      const mcp = wrapFileWrite({
        path: '/tmp/note.txt',
        mode: 'rewrite',
        cwd: '/tmp',
        host: 'test',
        snapshot_id: 'snap_testhash0000000000000000000001',
        hash: 'abc123',
      });
      const result = decodeRunResult(mcp.structuredContent);
      assert.equal(result.snapshot_id, 'snap_testhash0000000000000000000001');
      assert.equal(result.files_changed[0].hash, 'abc123');
      assert.equal(mcp._meta.snapshot_id, result.snapshot_id);
    } finally {
      if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
      else process.env.COMMANDER_AUDIT_PATH = previous;
      resetCompatProtocolForTests();
    }
  });
});

test('wrapFileEdit and wrapSnapshotRevert are file wrappers, not process wrappers', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  withDevice(() => {
    try {
      const edited = wrapFileEdit({
        path: '/tmp/note.txt',
        snapshot_id: 'snap_edit000000000000000000000000001',
        hash: 'def456',
        text: 'replaced 1 occurrence',
        cwd: '/tmp',
        host: 'test',
      });
      const editResult = decodeRunResult(edited.structuredContent);
      assert.equal(editResult.snapshot_id, 'snap_edit000000000000000000000000001');
      assert.equal(editResult.files_changed[0].op, 'edit');

      const reverted = wrapSnapshotRevert({
        snapshot_id: 'snap_rev0000000000000000000000000001',
        files_changed: [{ path: '/tmp/note.txt', op: 'restore', hash: 'aaa' }],
        cwd: '/tmp',
        host: 'test',
      });
      const revResult = decodeRunResult(reverted.structuredContent);
      assert.equal(revResult.snapshot_id, 'snap_rev0000000000000000000000000001');
      assert.equal(revResult.files_changed[0].op, 'restore');
    } finally {
      if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
      else process.env.COMMANDER_AUDIT_PATH = previous;
      resetCompatProtocolForTests();
    }
  });
});

test('file mutation fails closed instead of minting a session without authority', () => {
  resetCompatProtocolForTests();
  resetSharedSupervisorForTests();
  const previousDevice = process.env.COMMANDER_DEVICE_ID;
  const previousSession = process.env.COMMANDER_SESSION_ID;
  process.env.COMMANDER_DEVICE_ID = TEST_DEVICE;
  delete process.env.COMMANDER_SESSION_ID;
  try {
    assert.throws(
      () => wrapFileWrite({ path: '/tmp/note.txt', mode: 'rewrite', cwd: '/tmp', host: 'test' }),
      /requires COMMANDER_SESSION_ID or a supervisor-owned session/,
    );
  } finally {
    if (previousDevice === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previousDevice;
    if (previousSession === undefined) delete process.env.COMMANDER_SESSION_ID;
    else process.env.COMMANDER_SESSION_ID = previousSession;
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
  }
});

test('unset COMMANDER_DEVICE_ID fails closed before a file wrap mints a device', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_DEVICE_ID;
  delete process.env.COMMANDER_DEVICE_ID;
  try {
    assert.throws(() => getCompatIdentity(), CompatIdentityError);
    assert.throws(
      () => wrapFileWrite({ path: '/tmp/note.txt', mode: 'rewrite', cwd: '/tmp', host: 'test' }),
      CompatIdentityError,
    );
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previous;
    resetCompatProtocolForTests();
  }
});

test('compat file wrap with persistDir writes a durable audit_id', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-compat-audit-'));
  const previousJobs = process.env.COMMANDER_JOBS_DIR;
  const previousAudit = process.env.COMMANDER_AUDIT_PATH;
  process.env.COMMANDER_JOBS_DIR = persistDir;
  delete process.env.COMMANDER_AUDIT_PATH;
  resetCompatProtocolForTests({ isolatedMemory: false });
  try {
    withDevice(() => {
      const mcp = wrapFileWrite({
        path: '/tmp/note.txt',
        mode: 'rewrite',
        cwd: '/tmp',
        host: 'test',
        snapshot_id: 'snap_persist000000000000000000000001',
        hash: 'abc123',
      });
      const result = decodeRunResult(mcp.structuredContent);
      assert.match(result.audit_id, /^aud_[0-9a-f]{32}$/);
      assert.equal(result.snapshot_id, 'snap_persist000000000000000000000001');
      assert.equal(getCompatAuditStore().path, path.join(persistDir, 'audit.sqlite'));
    });
  } finally {
    if (previousJobs === undefined) delete process.env.COMMANDER_JOBS_DIR;
    else process.env.COMMANDER_JOBS_DIR = previousJobs;
    if (previousAudit === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previousAudit;
    resetCompatProtocolForTests();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('compat audit without persistDir or isolated path fails closed outside tests', () => {
  const previousJobs = process.env.COMMANDER_JOBS_DIR;
  const previousAudit = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_JOBS_DIR;
  delete process.env.COMMANDER_AUDIT_PATH;
  resetCompatProtocolForTests({ isolatedMemory: false });
  try {
    assert.throws(() => getCompatAuditStore(), AuditConfigError);
  } finally {
    if (previousJobs === undefined) delete process.env.COMMANDER_JOBS_DIR;
    else process.env.COMMANDER_JOBS_DIR = previousJobs;
    if (previousAudit === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previousAudit;
    resetCompatProtocolForTests();
  }
});
