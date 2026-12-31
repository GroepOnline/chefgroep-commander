#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [file, fallbackJobsDirArg] = process.argv.slice(2);
if (!file) {
  process.stderr.write('usage: ensure-runtime-env.mjs FILE [fallback-jobs-dir]\n');
  process.exit(2);
}
const home = process.env.HOME || '';
const fallbackJobsDir = fallbackJobsDirArg || path.join(home, '.local/state/chefgroep-commander/jobs');
const durableDeviceId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const original = fs.readFileSync(file, 'utf8');
let lines = original.split(/\r?\n/);
if (lines.at(-1) === '') lines = lines.slice(0, -1);

function hasKey(key) {
  const prefix = `${key}=`;
  return lines.some((entry) => entry.startsWith(prefix));
}
function valueFor(key) {
  const prefix = `${key}=`;
  const line = lines.find((entry) => entry.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : '';
}
function validateHttpsUrl(raw, name) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be an HTTPS URL`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${name} must be an HTTPS URL without credentials, query or fragment`);
  }
}
function validateJwksCacheMs() {
  if (!hasKey('COMMANDER_OAUTH_JWKS_CACHE_MS')) return;
  const rawCacheMs = valueFor('COMMANDER_OAUTH_JWKS_CACHE_MS');
  const cacheMs = /^\d+$/.test(rawCacheMs) ? Number.parseInt(rawCacheMs, 10) : Number.NaN;
  if (!Number.isInteger(cacheMs) || cacheMs < 0 || cacheMs > 3600000) {
    throw new Error('COMMANDER_OAUTH_JWKS_CACHE_MS must be an integer between 0 and 3600000');
  }
}
function validateOAuthEnv() {
  const oauthPlanePattern = /^[A-Za-z0-9:_-]{1,64}$/;
  const jwksPresent = hasKey('COMMANDER_OAUTH_JWKS_URL');
  const introspectionPresent =
    hasKey('COMMANDER_OAUTH_INTROSPECTION_URL') || hasKey('COMMANDER_OAUTH_SERVICE_TOKEN_FILE');
  if (jwksPresent && introspectionPresent) {
    throw new Error('OAuth cannot combine introspection and JWKS; configure one validation path');
  }

  const resource = valueFor('COMMANDER_OAUTH_RESOURCE');
  const authorizationServer = valueFor('COMMANDER_OAUTH_AUTHORIZATION_SERVER');
  const plane = valueFor('COMMANDER_OAUTH_PLANE');
  const jwksUrl = valueFor('COMMANDER_OAUTH_JWKS_URL');

  if (jwksPresent) {
    if (!jwksUrl || !resource || !authorizationServer || !plane) {
      throw new Error(
        'OAuth JWKS requires an explicit URL, resource, authorization server and plane'
      );
    }
    validateHttpsUrl(jwksUrl, 'COMMANDER_OAUTH_JWKS_URL');
    validateHttpsUrl(resource, 'COMMANDER_OAUTH_RESOURCE');
    validateHttpsUrl(authorizationServer, 'COMMANDER_OAUTH_AUTHORIZATION_SERVER');
    if (!oauthPlanePattern.test(plane)) {
      throw new Error('configured COMMANDER_OAUTH_PLANE is invalid');
    }
    validateJwksCacheMs();
    return true;
  }

  if (
    !introspectionPresent &&
    (hasKey('COMMANDER_OAUTH_RESOURCE') || hasKey('COMMANDER_OAUTH_PLANE'))
  ) {
    throw new Error(
      'OAuth requires COMMANDER_OAUTH_JWKS_URL or introspection credentials alongside resource and plane'
    );
  }
  if (hasKey('COMMANDER_OAUTH_AUTHORIZATION_SERVER')) {
    validateHttpsUrl(authorizationServer, 'COMMANDER_OAUTH_AUTHORIZATION_SERVER');
  }
  if (hasKey('COMMANDER_OAUTH_RESOURCE')) {
    validateHttpsUrl(resource, 'COMMANDER_OAUTH_RESOURCE');
  }
  if (hasKey('COMMANDER_OAUTH_PLANE') && !oauthPlanePattern.test(plane)) {
    throw new Error('configured COMMANDER_OAUTH_PLANE is invalid');
  }
  validateJwksCacheMs();
  return false;
}
function expandHome(value) {
  if (value === '$HOME') return home;
  if (value.startsWith('$HOME/')) return path.join(home, value.slice(6));
  if (value === '~') return home;
  if (value.startsWith('~/')) return path.join(home, value.slice(2));
  return value;
}

let jobsDir = valueFor('COMMANDER_JOBS_DIR');
let jobsAdded = false;
if (!jobsDir) {
  jobsDir = fallbackJobsDir;
  lines.push(`COMMANDER_JOBS_DIR=${jobsDir}`);
  jobsAdded = true;
}
jobsDir = expandHome(jobsDir);

const ledgerNames = ['runtime.json', 'native-run-runtime.json', 'native-tasks-runtime.json'];
const ledgerIds = new Set();
for (const name of ledgerNames) {
  const ledger = path.join(jobsDir, name);
  if (!fs.existsSync(ledger)) continue;
  let value;
  try {
    value = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  } catch {
    throw new Error(`cannot reconcile device identity from corrupt ledger: ${name}`);
  }
  if (!value?.device_id) continue;
  if (!durableDeviceId.test(value.device_id)) throw new Error(`invalid persisted device_id in ${name}`);
  ledgerIds.add(value.device_id);
}
if (ledgerIds.size > 1) throw new Error('persisted ledgers contain multiple device ids; refusing automatic identity selection');

const existing = valueFor('COMMANDER_DEVICE_ID');
if (existing && !durableDeviceId.test(existing)) throw new Error('configured COMMANDER_DEVICE_ID is invalid');
const ledgerId = ledgerIds.size === 1 ? [...ledgerIds][0] : '';
if (existing && ledgerId && existing !== ledgerId) {
  throw new Error('configured COMMANDER_DEVICE_ID conflicts with persisted ledger identity');
}
let source = 'existing';
if (!existing) {
  const deviceId = ledgerId || `dev_${crypto.randomBytes(16).toString('hex')}`;
  lines.push(`COMMANDER_DEVICE_ID=${deviceId}`);
  source = ledgerId ? 'ledger' : 'generated';
}

const oauthJwksConfigured = validateOAuthEnv();

const body = `${lines.join('\n')}\n`;
if (body !== original) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.env.runtime.${process.pid}.${Date.now()}.tmp`);
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}
process.stdout.write(`device_identity_source=${source}\n`);
process.stdout.write(`jobs_dir_added=${jobsAdded}\n`);
process.stdout.write(`oauth_jwks_configured=${oauthJwksConfigured}\n`);
