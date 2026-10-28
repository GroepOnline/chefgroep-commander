// d60f89aa: standalone fixture runs on the Node fallback and acknowledges
// its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { registerHooks } from 'node:module';

// Make optional integrations unavailable even when their source or SDK is installed.
// Register before loading Commander so transitive imports are checked as well.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/cheffactory|chefshare|(?:^|\/)brain(?:\/|$)|(?:^|\/)herdr(?:\/|$)|(?:^|\/)kater(?:\/|$)|openai|daytona|tunnel-client/i.test(specifier)) {
      throw new Error(`optional dependency unavailable: ${specifier}`);
    }
    const resolved = nextResolve(specifier, context);
    assert.ok(!resolved.url.includes('/node_modules/'), `unexpected dependency: ${resolved.url}`);
    return resolved;
  },
});
for (const dependency of ['cheffactory', 'chefshare', 'brain', 'herdr', 'kater', 'openai', '@daytona/sdk']) {
  await assert.rejects(import(dependency), /optional dependency unavailable/);
}
const { createGateway } = await import('../../../packages/gateway/src/server.mjs');
const { TargetFabric } = await import('../../../packages/targets/src/fabric.js');
const cwd = process.cwd();
const agent = path.join(cwd, 'agent');
const marker = path.join(cwd, 'executions');
await fs.writeFile(agent, '#!/bin/sh\nprintf x >> executions\nprintf standalone-ok\n', { mode: 0o700 });
let providerCalls = 0;
let fallbackCalls = 0;

async function exercise(targetFabric) {
  const gateway = createGateway({ deviceId: 'standalone', cwd, allowedDirectories: [cwd], agentBinaries: { cursor: agent }, targetFabric });
  try {
    const { url } = await gateway.listen();
    let session;
    let id = 0;
    async function rpc(method, params = {}) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(session ? { 'Mcp-Session-Id': session } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
      session ||= response.headers.get('mcp-session-id');
      return response.json();
    }
    await rpc('initialize', {});
    const catalog = await rpc('tools/list');
    assert.equal(catalog.result.tools.some((tool) => tool.name === 'target.prepare'), Boolean(targetFabric));
    const prepared = await rpc('tools/call', { name: 'target.prepare', arguments: { request_id: 'req-isolation', provider: 'unavailable', profile: 'agent-minimal', name: 'isolation' } });
    assert.equal(prepared.error.code, targetFabric ? -32602 : -32601);
    if (targetFabric) assert.equal(prepared.error.message, 'SPACE target preparation failed; inspect target before retrying');
    // A failed provision request must not launch an agent or try another provider.
    // Check the actual read operation, not a separate access() probe that races with file creation.
    await assert.rejects(fs.readFile(marker, 'utf8'), { code: 'ENOENT' });
    assert.equal(providerCalls, targetFabric ? 1 : 0);
    assert.equal(fallbackCalls, 0);

    const run = await rpc('tools/call', { name: 'machine.task', arguments: { device_id: 'standalone', agent_type: 'cursor', prompt: 'bounded local work', cwd, timeout_ms: 1000 } });
    assert.equal(run.result.isError, false);
    const task = run.result.structuredContent;
    assert.equal(task.status, 'done');
    assert.equal(task.result.stdout, 'standalone-ok');
    assert.equal(task.evidence.device_id, 'standalone');
    assert.match(task.evidence.session_id, /^ses_/);
    assert.match(task.evidence.job_id, /^job_/);
    assert.equal(await fs.readFile(marker, 'utf8'), 'x');
    await fs.unlink(marker);

    // Exercise the actual timeout path, not only a request carrying a budget.
    await fs.writeFile(agent, '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 });
    const bounded = await rpc('tools/call', { name: 'machine.task', arguments: { device_id: 'standalone', agent_type: 'cursor', prompt: 'bounded slow work', cwd, timeout_ms: 100 } });
    assert.equal(bounded.result.isError, true);
    assert.equal(bounded.result.structuredContent.status, 'failed');
    assert.equal(bounded.result.structuredContent.result.status, 'timeout');
    assert.equal(providerCalls, targetFabric ? 1 : 0);
    assert.equal(fallbackCalls, 0);
  } finally {
    await gateway.close();
    await fs.writeFile(agent, '#!/bin/sh\nprintf x >> executions\nprintf standalone-ok\n', { mode: 0o700 });
  }
}
await exercise(undefined);
await exercise(new TargetFabric({ providers: [
  { id: 'unavailable', async prepare() { providerCalls++; throw new Error('configured provider unavailable'); } },
  { id: 'fallback', async prepare() { fallbackCalls++; throw new Error('must not reroute'); } },
] }));
console.log('standalone composition verified');
