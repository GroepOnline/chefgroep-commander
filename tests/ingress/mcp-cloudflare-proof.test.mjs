import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  GATEWAY_CONTRACT,
  SERVER_NAME,
  SERVER_VERSION,
  surfaceHealth,
} from '../../packages/mcp-cloudflare/src/contract.mjs';

const proof = fileURLToPath(new URL('../../scripts/prove-mcp-cloudflare.mjs', import.meta.url));

async function fixture(t, contract = GATEWAY_CONTRACT, redirects = {}) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    // Ambient host scanners probe random loopback ports (Go-http-client).
    // Only the proof under test speaks here; ignore other clients so the
    // recorded request sequence stays deterministic.
    if (!/node/i.test(request.headers['user-agent'] || '')) {
      response.writeHead(404);
      response.end();
      return;
    }
    requests.push({ host: request.headers.host, path: request.url });
    if (redirects[request.url]) {
      response.writeHead(307, { location: redirects[request.url] });
      response.end();
      return;
    }
    response.setHeader('content-type', 'application/json');
    if (request.url === '/healthz') {
      response.end(JSON.stringify(surfaceHealth()));
      return;
    }
    if (request.url !== '/mcp' || request.method !== 'POST') {
      response.writeHead(404);
      response.end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    const results = {
      initialize: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      },
      'tools/list': {
        tools: ['commander_health', 'commander_identity', 'gateway_contract', 'local_action'].map(
          (name) => ({ name })
        ),
      },
      'tools/call': { content: [{ type: 'text', text: JSON.stringify(contract) }] },
    };
    response.end(
      JSON.stringify({ jsonrpc: '2.0', id: message.id, result: results[message.method] })
    );
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      })
  );
  return { port: server.address().port, requests };
}

function runProof(url) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [proof, url], {
      env: {},
      timeout: 8000,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test('Cloudflare proof normalizes localhost to its IPv4-only listener', async (t) => {
  const { port, requests } = await fixture(t);
  const result = await runProof(`http://localhost:${port}`);
  assert.equal(result.code, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.url, `http://127.0.0.1:${port}`);
  assert.equal(summary.listening, `127.0.0.1:${port}`);
  assert.deepEqual(
    requests.map((request) => request.path),
    ['/healthz', '/mcp', '/mcp', '/mcp']
  );
  assert.ok(requests.every((request) => request.host === `127.0.0.1:${port}`));
});

for (const route of ['/healthz', '/mcp']) {
  test(`Cloudflare proof never follows a ${route} redirect to another listener`, async (t) => {
    const target = await fixture(t);
    const source = await fixture(t, GATEWAY_CONTRACT, {
      [route]: `http://127.0.0.1:${target.port}${route}`,
    });
    const result = await runProof(`http://127.0.0.1:${source.port}`);
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.signal, null);
    assert.equal(result.stdout, '');
    assert.deepEqual(target.requests, []);
  });
}

for (const field of ['token', 'password', 'authorization']) {
  test(`Cloudflare proof rejects ${field} despite a false secrets flag`, async (t) => {
    const contract = { ...GATEWAY_CONTRACT, unexpected: { [field]: 'fixture-value' } };
    assert.equal(contract.secrets_included, false);
    const { port } = await fixture(t, contract);
    const result = await runProof(`http://127.0.0.1:${port}`);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /FAIL contract text looks like a secret dump/);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /fixture-value/);
  });
}
