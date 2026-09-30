import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import * as localAction from '../../packages/mcp-cloudflare/src/local-action.mjs';
import { executeLocalCommand } from '../../packages/mcp-cloudflare/src/local-action.mjs';

test('even an execute identity cannot run an arbitrary executable', async () => {
  await assert.rejects(
    executeLocalCommand('printf command-must-not-run', {
      identity: { scopes: ['commander:read', 'commander:execute'] },
    }),
    /disabled/,
  );
});

test('disabled action cannot spawn, proxy, echo secrets or allocate output', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network'); });
  for (const command of ['cat /etc/passwd', 'sleep 9999', 'yes output', 'SECRET'.repeat(100000)]) {
    await assert.rejects(executeLocalCommand(command, {
      identity: { scopes: ['commander:read', 'commander:execute'] }, authorization: 'Bearer SECRET',
    }), (error) => {
      assert.equal(error.message, localAction.LOCAL_ACTION_DISABLED);
      assert.ok(error.message.length < 128);
      return true;
    });
  }
  assert.equal(network.mock.callCount(), 0);
  assert.equal(localAction.spawnLocalCommand, undefined);
  assert.equal(localAction.createLocalActionExecutor, undefined);
  const source = await readFile(new URL('../../packages/mcp-cloudflare/src/local-action.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /node:child_process|node:http|fetch\s*\(/);
});
