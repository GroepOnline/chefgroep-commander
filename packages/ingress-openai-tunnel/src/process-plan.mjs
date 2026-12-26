import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildEnv } from '../../jobs/src/env.js';
import { assertNoAdminKey } from './secrets.mjs';

export function computeBackoff(attempt, { initial_ms = 200, max_ms = 5_000, multiplier = 2 } = {}) {
  const n = Math.max(0, Number(attempt) || 0);
  return Math.min(max_ms, initial_ms * multiplier ** n);
}

export function formatBearerHeaderValue(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error('gateway bearer token must not be empty');
  }
  return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function writePrivateHeaderFile(targetFile, headerValue) {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true });
  const tempFile = path.join(
    dir,
    `.gateway-auth-header.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    fs.writeFileSync(tempFile, `${headerValue}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tempFile, targetFile);
  } catch (error) {
    fs.rmSync(tempFile, { force: true });
    throw error;
  }
}

export function buildProcessPlan({ adapter, secrets, useManagedRuntime, binaryPath }) {
  const env = buildChildEnv({
    CONTROL_PLANE_TUNNEL_ID: secrets.tunnel_id,
    MCP_SERVER_URL: adapter.mcp_url,
    HEALTH_LISTEN_ADDR: adapter.health_listen_addr,
    LOG_FORMAT: 'json',
    LOG_LEVEL: 'info',
    MCP_STARTUP_WAIT_TIMEOUT: '60s',
  });
  delete env.OPENAI_ADMIN_KEY;
  delete env.OPENAI_ADMIN_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.CONTROL_PLANE_API_KEY;
  assertNoAdminKey(env);

  let authHeaderFile = null;
  let authHeaderDir = null;
  let ensureAuthHeaderFile = null;
  let cleanupAuthHeaderFile = null;

  if (secrets.gateway_bearer_file || secrets.gateway_bearer) {
    const rawBearer =
      secrets.gateway_bearer ?? fs.readFileSync(secrets.gateway_bearer_file, 'utf8');
    const headerValue = formatBearerHeaderValue(rawBearer);
    if (adapter?.status_file) {
      const safeId = String(adapter.id || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
      authHeaderFile = path.join(
        path.dirname(path.resolve(adapter.status_file)),
        `.gateway-auth-header-${safeId}`
      );
    } else {
      authHeaderDir = fs.mkdtempSync(
        path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'commander-ingress-auth-')
      );
      authHeaderFile = path.join(authHeaderDir, 'gateway-auth-header');
    }
    ensureAuthHeaderFile = () => {
      if (authHeaderDir) fs.mkdirSync(authHeaderDir, { recursive: true, mode: 0o700 });
      writePrivateHeaderFile(authHeaderFile, headerValue);
      return authHeaderFile;
    };
    cleanupAuthHeaderFile = () => {
      fs.rmSync(authHeaderFile, { force: true });
      if (authHeaderDir) fs.rmSync(authHeaderDir, { recursive: true, force: true });
    };
    ensureAuthHeaderFile();
  }

  const argv = [binaryPath];
  if (useManagedRuntime) {
    argv.push('runtimes', 'connect', adapter.alias, '--json');
  } else {
    argv.push(
      'run',
      `--control-plane.api-key=file:${secrets.api_key_file}`,
      `--mcp.server-url=${adapter.mcp_url}`,
      `--health.listen-addr=${adapter.health_listen_addr}`,
      '--log.format=json',
      '--log.level=info',
    );
    if (authHeaderFile) {
      argv.push(`--mcp.extra-headers=Authorization: file:${authHeaderFile}`);
    }
  }

  if (useManagedRuntime) {
    env.CONTROL_PLANE_API_KEY = 'file:' + secrets.api_key_file;
    if (authHeaderFile) {
      env.MCP_EXTRA_HEADERS = `Authorization: file:${authHeaderFile}`;
    }
  }

  const joined = argv.join(' ');
  if (
    joined.includes(secrets.api_key) ||
    (secrets.gateway_bearer && joined.includes(secrets.gateway_bearer)) ||
    (secrets.gateway_bearer && env.MCP_EXTRA_HEADERS?.includes(secrets.gateway_bearer))
  ) {
    throw new Error('secret leaked into argv');
  }

  return {
    argv,
    env,
    cwd: process.cwd(),
    mcp_url: adapter.mcp_url,
    health_listen_addr: adapter.health_listen_addr,
    use_managed_runtime: Boolean(useManagedRuntime),
    principal: { id: `ingress:${adapter.id}`, kind: 'chatgpt' },
    auth_header_file: authHeaderFile,
    ensureAuthHeaderFile,
    cleanupAuthHeaderFile,
  };
}
