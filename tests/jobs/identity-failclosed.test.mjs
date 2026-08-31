import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import {
  IdentityError,
  JobSupervisor,
  getLocalIdentity,
  getSharedSupervisor,
  installSharedSupervisor,
  resetIdentityForTests,
  resetSharedSupervisorForTests,
} from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';
import {
  CompatIdentityError,
  getCompatIdentity,
  resetCompatProtocolForTests,
} from '../../packages/mcp-compat/src/protocol-adapter.js';

test('getLocalIdentity fails closed without COMMANDER_DEVICE_ID', () => {
  const previous = process.env.COMMANDER_DEVICE_ID;
  delete process.env.COMMANDER_DEVICE_ID;
  resetSharedSupervisorForTests();
  resetIdentityForTests();
  try {
    assert.throws(() => getLocalIdentity(), IdentityError);
    assert.throws(() => getSharedSupervisor(), IdentityError);
  } finally {
    resetSharedSupervisorForTests();
    resetIdentityForTests();
    if (previous === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previous;
  }
});

test('COMMANDER_DEVICE_ID that disagrees with an installed supervisor fails closed', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-id-mismatch-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test' });
  supervisor.openSession({ device_id, cwd });
  installSharedSupervisor(supervisor);
  const previous = process.env.COMMANDER_DEVICE_ID;
  process.env.COMMANDER_DEVICE_ID = 'dev_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  resetCompatProtocolForTests();
  try {
    assert.throws(() => getCompatIdentity(), CompatIdentityError);
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previous;
    resetCompatProtocolForTests();
    resetSharedSupervisorForTests();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
