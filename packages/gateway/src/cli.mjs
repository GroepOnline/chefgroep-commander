#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createGateway } from './server.mjs';
import { RemoteDeviceRouter, parseDeviceRoutes } from './remote-router.mjs';
import { normalizeBearerToken } from './auth.mjs';
import { getLocalIdentity } from '../../jobs/src/identity.js';
import { Policy } from '../../policy/src/index.js';
import { rescheduleScreenshotRetention } from '../../screen/src/index.js';

function positivePort(raw, fallback = 18791) {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('COMMANDER_PORT must be an integer between 1 and 65535');
  }
  return value;
}


function enabled(raw) {
  return ['1', 'true', 'yes', 'on'].includes(String(raw ?? '').trim().toLowerCase());
}

function screenRetentionMs(raw) {
  const value = raw == null || raw === '' ? 15 * 60_000 : Number(raw);
  if (!Number.isInteger(value) || value < 60_000 || value > 24 * 60 * 60_000) {
    throw new Error('COMMANDER_SCREEN_RETENTION_MS must be between 60000 and 86400000');
  }
  return value;
}

function screenPerMinute(raw) {
  const value = raw == null || raw === '' ? 12 : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 600) {
    throw new Error('COMMANDER_SCREEN_PER_MINUTE must be an integer between 1 and 600');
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
const screenCaptureEnabled = enabled(process.env.COMMANDER_SCREEN_CAPTURE);
const screenRetention = screenRetentionMs(process.env.COMMANDER_SCREEN_RETENTION_MS);
if (screenCaptureEnabled && !incomingBearerToken) {
  throw new Error('COMMANDER_SCREEN_CAPTURE requires COMMANDER_BEARER_TOKEN_FILE');
}
const screenOutputDir = path.resolve(
  process.env.COMMANDER_SCREEN_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'chefgroep-commander', 'screens'),
);
if (screenCaptureEnabled) {
  await rescheduleScreenshotRetention(screenOutputDir, { olderThanMs: screenRetention });
}
const screenPolicy = screenCaptureEnabled
  ? Policy.trusted({
      principal: { id: 'gateway-screen', kind: 'chatgpt' },
      capabilities: ['screen.capture'],
      rateLimits: { screenPerMinute: screenPerMinute(process.env.COMMANDER_SCREEN_PER_MINUTE) },
    })
  : null;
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
  screenPolicy,
  screenOutputDir,
  screenRetentionMs: screenRetention,
});
const listening = await gateway.listen();
console.log(JSON.stringify({
  event: 'commander.gateway.ready',
  device_id: deviceId,
  remote_routes: remoteRouter.size,
  auth_required: Boolean(incomingBearerToken),
  screen_capture_enabled: screenCaptureEnabled,
  screen_retention_ms: screenRetention,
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
