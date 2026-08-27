#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from './server.mjs';
import { RemoteDeviceRouter, parseDeviceRoutes } from './remote-router.mjs';
import { normalizeBearerToken } from './auth.mjs';
import { getLocalIdentity } from '../../jobs/src/identity.js';

function positivePort(raw, fallback = 18791) {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('COMMANDER_PORT must be an integer between 1 and 65535');
  }
  return value;
}

function loadTokenFile(envName) {
  const file = process.env[envName];
  if (!file) return null;
  return normalizeBearerToken(fs.readFileSync(path.resolve(file), 'utf8'));
}

const identity = getLocalIdentity();
const deviceId = process.env.COMMANDER_DEVICE_ID || identity.device_id;
const cwd = path.resolve(process.env.COMMANDER_CWD || process.cwd());
const host = process.env.COMMANDER_HOST || '127.0.0.1';
const port = positivePort(process.env.COMMANDER_PORT);
const allowedDirectories = (process.env.COMMANDER_ALLOWED_DIRS || cwd)
  .split(path.delimiter)
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => path.resolve(value));
const deviceRoutes = parseDeviceRoutes(process.env.COMMANDER_DEVICE_ROUTES);
const incomingBearerToken = loadTokenFile('COMMANDER_BEARER_TOKEN_FILE');
const routeBearerToken = loadTokenFile('COMMANDER_ROUTE_BEARER_TOKEN_FILE');
const persistDir = process.env.COMMANDER_JOBS_DIR ? path.resolve(process.env.COMMANDER_JOBS_DIR) : null;
const remoteRouter = new RemoteDeviceRouter({
  routes: deviceRoutes,
  bearerToken: routeBearerToken,
});

const gateway = createGateway({
  deviceId,
  cwd,
  host,
  port,
  allowedDirectories,
  remoteRouter,
  bearerToken: incomingBearerToken,
  persistDir,
});
const listening = await gateway.listen();
console.log(JSON.stringify({
  event: 'commander.gateway.ready',
  device_id: deviceId,
  remote_routes: remoteRouter.size,
  auth_required: Boolean(incomingBearerToken),
  ...listening,
}));

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  try {
    await gateway.close();
  } finally {
    console.log(JSON.stringify({ event: 'commander.gateway.stopped', signal }));
    process.exit(0);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
