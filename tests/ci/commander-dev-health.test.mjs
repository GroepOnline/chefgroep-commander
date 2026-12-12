import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../scripts/commander-dev.mjs', import.meta.url));
const run = promisify(execFile);

test('health CLI accepts Commander in local fallback mode, not another service with the same ok flags', async (t) => {
  let payload = {
    service: 'chefgroep-commander-gateway',
    ok: true,
    runtime: { ok: true, status: 'degraded' },
  };
  const server = createServer((request, response) => {
    assert.equal(request.url, '/healthz');
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const args = [cli, 'health', `http://127.0.0.1:${server.address().port}`];
  assert.equal(JSON.parse((await run(process.execPath, args)).stdout).ok, true);
  payload = { ...payload, service: 'unrelated-test-service' };
  await assert.rejects(run(process.execPath, args), (error) => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).ok, false);
    return true;
  });
});
