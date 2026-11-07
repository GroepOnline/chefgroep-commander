import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GRAPH_NODES } from '../../packages/graph/src/catalog.js';
import { PLAN_RECEIPT_FILE } from '../../packages/graph/src/receipt.js';
import { GraphDenied, createGraphRuntime } from '../../packages/graph/src/runtime.js';

const COMMAND = 'echo receipt-must-not-store-this-command';

test('a receipt line records the plan decision and never the command', async () => {
  assert.equal(
    GRAPH_NODES.some((node) => node.id === 'receipt'),
    false
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plan-receipt-'));
  const file = path.join(dir, PLAN_RECEIPT_FILE);
  try {
    const plain = createGraphRuntime({ host: 'gateway' });
    const untouched = await plain.walk({ operation: 'machine.devices' });
    assert.equal(untouched.resident_invoked, false);
    assert.equal(fs.existsSync(file), false);

    const runtime = createGraphRuntime({ host: 'worker', receiptDir: dir });
    const plan = await runtime.walk({
      operation: 'machine.run',
      device_id: 'dev-receipt',
      session_id: 'sess-1',
    });
    assert.equal(plan.resident_invoked, false);
    assert.equal(plan.steps.at(-1).id, 'commanderd');
    assert.equal(plan.steps.at(-1).invoked, false);

    await assert.rejects(
      () =>
        runtime.walk({
          operation: 'machine.run',
          device_id: 'dev-receipt',
          command: COMMAND,
          env: { TOKEN: 'secret-value' },
          secret: 'super-secret',
        }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_INPUT_REJECTED'
    );

    const body = fs.readFileSync(file, 'utf8');
    assert.equal(body.includes(COMMAND), false);
    assert.equal(body.includes('secret-value'), false);
    assert.equal(body.includes('super-secret'), false);
    assert.equal(body.includes('sess-1'), false);
    const lines = body.trim().split('\n');
    assert.equal(lines.length, 1);
    const row = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(row).sort(), [
      'audit_sha256',
      'decision',
      'device_id',
      'operation',
    ]);
    assert.equal(row.operation, 'machine.run');
    assert.equal(row.device_id, 'dev-receipt');
    assert.equal(row.decision, 'handoff');
    assert.equal(row.audit_sha256, plan.audit_sha256);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('control walks append a settled line and a missing directory is optional', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plan-receipt-'));
  try {
    const plan = await createGraphRuntime({ receiptDir: dir }).walk({
      operation: 'machine.devices',
    });
    const row = JSON.parse(fs.readFileSync(path.join(dir, PLAN_RECEIPT_FILE), 'utf8').trim());
    assert.equal(row.decision, 'settled');
    assert.equal(row.device_id, null);
    assert.equal(row.audit_sha256, plan.audit_sha256);
    assert.equal(plan.resident_invoked, false);
    assert.throws(
      () => createGraphRuntime({ receiptDir: 1 }),
      (err) => err.code === 'GRAPH_RECEIPT_REJECTED'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
