import http from 'node:http';
import { readFileSync } from 'node:fs';
import { renderPage } from '../../../packages/operator-web/src/pages.mjs';

const root = new URL('../../../packages/operator-web/src/', import.meta.url);
const assets = new Map([
  ['/ui/connect.css', ['operator.css', 'text/css; charset=utf-8']],
  ['/ui/connect.js', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/ui/snapshot.mjs', ['snapshot.mjs', 'text/javascript; charset=utf-8']],
  ['/ui/components.mjs', ['components.mjs', 'text/javascript; charset=utf-8']],
].map(([route, [file, type]]) => [route, { type, body: readFileSync(new URL(file, root), 'utf8') }]));

const snapshot = {
  schema_version: 1,
  observed_at: '2026-09-24T12:00:00.000Z',
  availability: { health: 'ready', devices: 'ready', sessions: 'ready', jobs: 'unavailable', audit: 'ready' },
  health: { ok: false, status: 'degraded', service: 'chefgroep-commander-gateway', device_id: 'fixture-device', auth_required: true },
  devices: [
    { device_id: 'fixture-device', health: 'stale', lifecycle: 'active', route: 'local' },
    { device_id: 'runner-amd64', health: 'healthy', lifecycle: 'active', route: 'remote' },
  ],
  sessions: [{ session_id: 'session-fixture', created: '2026-09-24T11:58:00.000Z', kind: 'oauth', sub: 'fixture-operator' }],
  jobs: [],
  audit: [{
    audit_id: 'audit-fixture',
    ts: '2026-09-24T11:59:30.000Z',
    type: 'gateway.request',
    action: 'list',
    status: 'ok',
    device_id: 'fixture-device',
    session_id: 'session-fixture',
    principal: 'fixture',
    redacted_summary: 'Synthetic browser fixture; no live credentials or runtime data.',
  }],
};

function account() {
  return {
    subject: 'fixture-operator', issuer: 'https://identity.example',
    resource: 'https://commander.example/mcp', clientId: 'fixture-browser-client',
    scopes: ['commander:read'], expiresAt: new Date(Date.now() + 300_000).toISOString(),
    accountUrl: 'https://identity.example/account', connectionsUrl: 'https://identity.example/connections',
  };
}

let failNext = process.env.FIXTURE_FAIL_FIRST === '1';
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const asset = assets.get(url.pathname);
  if (request.method === 'GET' && asset) {
    response.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
    response.end(asset.body);
    return;
  }
  if (request.method === 'GET' && ['/', '/connect', '/app'].includes(url.pathname)) {
    const origin = `http://${request.headers.host}`;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'" });
    response.end(renderPage({
      page: url.pathname === '/app' ? 'app' : url.pathname === '/connect' ? 'connect' : 'home',
      origin,
      mcpUrl: `${origin}/mcp`,
      loginEnabled: true,
      user: url.pathname === '/app' ? { sub: 'fixture-operator' } : null,
      csrf: url.pathname === '/app' ? 'fixture-csrf' : null,
      account: url.pathname === '/app' ? account() : null,
      identityProviderLabel: 'Fixture Identity',
    }));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/app/api/session') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(account()));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/app/api/snapshot') {
    if (failNext) {
      failNext = false;
      response.writeHead(503, { 'Content-Type': 'application/json' });
      response.end('{"error":"synthetic failure"}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(snapshot));
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  console.log(`http://127.0.0.1:${port}/app`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
