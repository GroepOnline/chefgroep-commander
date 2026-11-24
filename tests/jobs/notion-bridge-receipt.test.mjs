import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitNotionBridgeReceipt } from '../../packages/jobs/src/notion-bridge-receipt.js';
import { RuntimeLedgerAdapter } from '../../packages/jobs/src/runtime-ledger.js';

test('emitNotionBridgeReceipt skips when NOTION_BRIDGE_URL is unset or state is non-terminal', () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return { ok: true };
  };
  assert.equal(
    emitNotionBridgeReceipt(
      { kind: 'job', id: 'j-1', state: 'exited' },
      { bridgeUrl: '', fetchImpl }
    ),
    false
  );
  assert.equal(
    emitNotionBridgeReceipt(
      { kind: 'job', id: 'j-1', state: 'running' },
      { bridgeUrl: 'https://notion-bridge.chefgroep.online/ingest', fetchImpl }
    ),
    false
  );
  assert.equal(called, 0);
});

test('emitNotionBridgeReceipt sends Access headers and dedupe payload on terminal state', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true };
  };
  const ok = emitNotionBridgeReceipt(
    { kind: 'job', id: 'j-42', state: 'exited', reason: null },
    {
      bridgeUrl: 'https://notion-bridge.chefgroep.online/ingest',
      clientId: 'cid',
      clientSecret: 'csec',
      host: 'weg54',
      fetchImpl,
    }
  );
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://notion-bridge.chefgroep.online/ingest');
  assert.equal(calls[0].init.headers['CF-Access-Client-Id'], 'cid');
  assert.equal(calls[0].init.headers['CF-Access-Client-Secret'], 'csec');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.source, 'agent');
  assert.equal(body.dedupe_key, 'commander:job:j-42:exited');
  assert.equal(body.host, 'weg54');
});

test('emitNotionBridgeReceipt fails soft when fetch rejects', async () => {
  const fetchImpl = async () => {
    throw new Error('network down');
  };
  const ok = emitNotionBridgeReceipt(
    { kind: 'task', id: 't-9', state: 'failed', reason: 'boom' },
    { bridgeUrl: 'https://notion-bridge.chefgroep.online/ingest', fetchImpl }
  );
  assert.equal(ok, true);
});

test('RuntimeLedgerAdapter emits receipt for terminal job and task', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-ledger-bridge-'));
  const events = [];
  const adapter = new RuntimeLedgerAdapter({
    device_id: 'dev-1',
    persistDir: dir,
    receiptEmitter: (ev) => events.push(ev),
  });
  adapter.recordJob({ job_id: 'job-1', session_id: 's-1', state: 'running' });
  adapter.recordJob({ job_id: 'job-1', session_id: 's-1', state: 'exited', exitCode: 0 });
  adapter.recordTask({ task_id: 'task-1', session_id: 's-1', status: 'failed', error: 'bad_exit' });

  assert.equal(events.length, 3);
  assert.equal(events[1].kind, 'job');
  assert.equal(events[1].state, 'exited');
  assert.equal(events[2].kind, 'task');
  assert.equal(events[2].state, 'failed');
  assert.equal(events[2].reason, 'bad_exit');
  fs.rmSync(dir, { recursive: true, force: true });
});
