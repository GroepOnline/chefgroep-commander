import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeRunResult } from '../../packages/protocol/src/index.js';
import {
  resetCompatProtocolForTests,
  wrapFileEdit,
  wrapFileWrite,
  wrapSnapshotRevert,
} from '../../packages/mcp-compat/src/protocol-adapter.js';

test('wrapFileWrite without snapshot_id stays null (CHE-163 seam)', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  try {
    const mcp = wrapFileWrite({ path: '/tmp/note.txt', mode: 'rewrite', cwd: '/tmp', host: 'test' });
    const result = decodeRunResult(mcp.structuredContent);
    assert.equal(result.snapshot_id, null);
    assert.equal(result.files_changed[0].path, '/tmp/note.txt');
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previous;
    resetCompatProtocolForTests();
  }
});

test('successful mutation wrapper carries non-null snapshot_id and files_changed hash', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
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

test('wrapFileEdit and wrapSnapshotRevert are file wrappers, not process wrappers', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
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
