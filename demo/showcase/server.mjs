// Commander showcase server: loopback Streamable HTTP gateway + native
// commanderd, configured for the headless-client → visual-desktop demo.
//
// Runs on the VISUAL host (the desktop whose screen the client should drive).
// Env (all optional unless noted):
//   COMMANDER_MCP_TOKEN   bearer token clients must send (required)
//   COMMANDER_DEMO_HOME   run/state dir          (default ~/commander-demo)
//   COMMANDER_DEMO_DEVICE device_id advertised   (default `<hostname>-desktop`)
//   COMMANDER_DEMO_PORT   loopback listen port   (default 8081)
//   COMMANDERD_BIN        path to commanderd     (default ../../target/release/commanderd)
//   COMMANDER_DEMO_EXTRA_DIRS  extra allowed dirs, ':' separated
//
// ADR-0006: binds 127.0.0.1 only. Reach it from a headless client via
// start-tunnel.sh (tailscale-ssh + ssh -L), never by rebinding to 0.0.0.0.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const home = os.homedir();
const demoHome = process.env.COMMANDER_DEMO_HOME ?? path.join(home, 'commander-demo');
const deviceId = process.env.COMMANDER_DEMO_DEVICE ?? `${os.hostname()}-desktop`;
const port = Number(process.env.COMMANDER_DEMO_PORT ?? 8081);
const token = process.env.COMMANDER_MCP_TOKEN?.trim();
const commanderd = process.env.COMMANDERD_BIN ?? path.join(repo, 'target', 'release', 'commanderd');

// configuredBearerToken() trims again and maps blank input to "no auth" —
// reject blank or whitespace-bearing tokens here so the gateway never comes
// up anonymously by accident.
if (!token || /\s/.test(token)) {
  console.error('COMMANDER_MCP_TOKEN is required and must not contain whitespace');
  console.error('(generate one: openssl rand -hex 16)');
  process.exit(2);
}
if (!fs.existsSync(commanderd)) {
  console.error(`commanderd binary not found at ${commanderd}`);
  console.error('Build it: cargo build --release -p commanderd');
  console.error('or set COMMANDERD_BIN to an existing binary.');
  process.exit(2);
}

const dirs = [demoHome];
for (const d of [path.join(home, 'Desktop'), path.join(home, 'Bureaublad')]) {
  if (fs.existsSync(d)) dirs.push(d);
}
for (const d of (process.env.COMMANDER_DEMO_EXTRA_DIRS ?? '').split(':').filter(Boolean)) {
  dirs.push(d);
}
for (const d of ['state', 'screens']) {
  fs.mkdirSync(path.join(demoHome, d), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(demoHome, d), 0o700); // screenshot gate requires 0700
}

const gateway = createGateway({
  deviceId,
  cwd: demoHome,
  host: '127.0.0.1',
  port,
  persistDir: path.join(demoHome, 'state'),
  nativeCommanderdPath: commanderd,
  allowedDirectories: dirs,
  bearerToken: token,
  taskPolicy: Policy.trusted({
    principal: { id: 'demo-client', kind: 'agent' },
    allowedDirectories: dirs,
    capabilities: [
      // read-only service introspection; start/stop stay denied
      'system.service:status:*',
    ],
  }),
  screenPolicy: Policy.trusted({
    principal: { id: 'demo-client', kind: 'agent' },
    capabilities: ['screen.capture'],
    rateLimits: { screenPerMinute: 12 },
  }),
  screenOutputDir: path.join(demoHome, 'screens'),
  screenEnvironment: {
    ...process.env,
    DISPLAY: process.env.DISPLAY ?? ':0',
    XAUTHORITY: process.env.XAUTHORITY ?? path.join(home, '.Xauthority'),
    // Never fabricate a session type: XDG_SESSION_TYPE is inherited via
    // process.env when genuinely set; an unknown session must stay under the
    // desktop-portal path (ADR-0008), not fall back to native X11 capture.
  },
});
const listening = await gateway.listen();
console.log('COMMANDER_GATEWAY_LISTENING', JSON.stringify(listening));
