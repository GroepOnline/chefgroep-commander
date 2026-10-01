import assert from 'node:assert/strict';
import test from 'node:test';
import { mountWebMcp } from '../../packages/operator-web/src/app.mjs';

test('unsupported WebMCP is a no-op and does not introduce a transport', () => {
  let calls = 0;
  const dispose = mountWebMcp({}, { refresh: () => calls++, readSnapshot: () => null });
  dispose();
  assert.equal(calls, 0);
});

test('WebMCP uses same-origin refresh and fails closed on stale, unauthorized and disposed state', async () => {
  let tool,
    options,
    snapshot = null,
    calls = 0;
  const dispose = mountWebMcp(
    {
      modelContext: {
        registerTool(value, config) {
          tool = value;
          options = config;
        },
      },
    },
    { refresh: async () => calls++, readSnapshot: () => snapshot }
  );
  assert.equal(tool.name, 'commander_operator_snapshot');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.untrustedContentHint, true);
  assert.equal(options.exposedTo, undefined);
  assert.deepEqual(tool.inputSchema, {
    type: 'object',
    properties: {},
    additionalProperties: false,
  });
  await assert.rejects(tool.execute({ url: 'https://attacker.invalid/' }), /no arguments/);
  assert.equal(calls, 0);
  const cancelled = AbortSignal.abort();
  await assert.rejects(tool.execute({}, { signal: cancelled }), /cancelled/);
  assert.equal(calls, 0);
  await assert.rejects(tool.execute({}), /No fresh authenticated/);
  snapshot = { observed_at: 'fixture', health: { ok: true } };
  assert.deepEqual(JSON.parse(await tool.execute({})), snapshot);
  snapshot = null;
  await assert.rejects(tool.execute({}), /No fresh authenticated/);
  dispose();
  assert.equal(options.signal.aborted, true);
  await assert.rejects(tool.execute({}), /closed/);
});

test('optional WebMCP registration failure cannot break the operator UI', async () => {
  for (const registerTool of [
    () => {
      throw new Error('denied');
    },
    () => Promise.reject(new Error('denied')),
  ]) {
    const dispose = mountWebMcp(
      { modelContext: { registerTool } },
      { refresh() {}, readSnapshot() {} }
    );
    await Promise.resolve();
    dispose();
  }
});
