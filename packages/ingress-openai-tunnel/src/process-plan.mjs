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

function trustedBaseDirs() {
  const candidates = [
    process.env.XDG_RUNTIME_DIR,
    process.env.XDG_STATE_HOME,
    process.env.XDG_CONFIG_HOME,
    process.env.HOME,
    os.homedir(),
    os.tmpdir(),
    process.cwd(),
  ].filter((entry) => typeof entry === 'string' && entry.trim().length > 0);
  const roots = new Set();
  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    roots.add(resolved);
    try {
      roots.add(fs.realpathSync(resolved));
    } catch {
      /* ignore non-existent env dirs */
    }
  }
  return [...roots];
}

function isWithinDir(candidatePath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isWithinOrEqualDir(candidatePath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function nearestExistingRealpath(targetPath) {
  let cursor = path.resolve(targetPath);
  while (true) {
    try {
      return fs.realpathSync(cursor);
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return null;
      cursor = parent;
    }
  }
}

function resolveContainedPath(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${label} must be a non-empty path`);
  }
  if (rawPath.includes('\0')) {
    throw new Error(`${label} must not contain NUL bytes`);
  }
  if (rawPath.split(/[\\/]+/).includes('..')) {
    throw new Error(`${label} must not contain path traversal segments`);
  }
  const resolved = path.resolve(rawPath);
  if (resolved === path.parse(resolved).root) {
    throw new Error(`${label} must not be a filesystem root`);
  }
  const roots = trustedBaseDirs();
  const matchedRoot = roots.find((root) => isWithinDir(resolved, root));
  if (!matchedRoot) {
    throw new Error(`${label} must be within an allowed runtime, state, home, or temp directory`);
  }
  const rel = path.relative(matchedRoot, resolved);
  const contained = path.resolve(matchedRoot, rel);
  if (!isWithinDir(contained, matchedRoot)) {
    throw new Error(`${label} escaped allowed directory`);
  }
  const realAncestor = nearestExistingRealpath(contained);
  if (realAncestor && !roots.some((root) => isWithinOrEqualDir(realAncestor, root))) {
    throw new Error(`${label} resolves outside allowed directories`);
  }
  return { file: contained, root: matchedRoot };
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function parseStaleHeaderPid(fileName, prefix) {
  if (fileName.startsWith(prefix)) {
    const suffix = fileName.slice(prefix.length);
    const match = /^([1-9]\d*)-[0-9a-f]{12}$/.exec(suffix);
    if (match) {
      const pid = Number(match[1]);
      return Number.isSafeInteger(pid) ? pid : null;
    }
  }
  const tmpMatch = /^\.gateway-auth-header\.([1-9]\d*)\.[0-9a-f]{12}\.tmp$/.exec(fileName);
  if (tmpMatch) {
    const pid = Number(tmpMatch[1]);
    return Number.isSafeInteger(pid) ? pid : null;
  }
  return null;
}

function cleanupStaleHeaderFiles(baseDir, safeId, currentFileName) {
  const safeBase = path.resolve(baseDir);
  let entries;
  try {
    entries = fs.readdirSync(safeBase, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const prefix = `.gateway-auth-header-${safeId}-`;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = path.basename(entry.name);
    if (name !== entry.name || name === currentFileName) continue;
    const pid = parseStaleHeaderPid(name, prefix);
    if (pid == null || isProcessAlive(pid)) continue;
    const candidate = path.resolve(safeBase, name);
    if (path.dirname(candidate) !== safeBase) continue;
    try {
      fs.rmSync(candidate, { force: true });
    } catch {
      /* best-effort stale file cleanup */
    }
  }
}

function ensurePrivateLeafDir(dirPath) {
  const safeDir = path.resolve(dirPath);
  const parentDir = path.dirname(safeDir);
  if (parentDir !== safeDir) {
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  }
  try {
    fs.mkdirSync(safeDir, { mode: 0o700 });
    return true;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const stat = fs.lstatSync(safeDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('auth header directory must be a non-symlink directory');
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new Error('auth header directory must be owned by current user');
    }
    if ((stat.mode & 0o077) !== 0) {
      fs.chmodSync(safeDir, 0o700);
    }
    return false;
  }
}

function writePrivateHeaderFile(baseDir, fileName, headerValue) {
  const safeBase = path.resolve(baseDir);
  const safeName = path.basename(fileName);
  if (!safeName || safeName === '.' || safeName === '..' || safeName !== fileName) {
    throw new Error('auth header filename must be a simple basename');
  }
  const targetFile = path.resolve(safeBase, safeName);
  if (path.dirname(targetFile) !== safeBase) {
    throw new Error('auth header target escaped base directory');
  }
  fs.mkdirSync(safeBase, { recursive: true, mode: 0o700 });
  const tempName = `.gateway-auth-header.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tempFile = path.resolve(safeBase, tempName);
  if (path.dirname(tempFile) !== safeBase) {
    throw new Error('auth header temp file escaped base directory');
  }
  try {
    fs.writeFileSync(tempFile, `${headerValue}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tempFile, targetFile);
  } catch (error) {
    fs.rmSync(tempFile, { force: true });
    throw error;
  }
  return targetFile;
}

export function buildProcessEnv({ adapter, secrets, useManagedRuntime = false } = {}) {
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
  if (useManagedRuntime && secrets.api_key_file) {
    env.CONTROL_PLANE_API_KEY = 'file:' + secrets.api_key_file;
  }
  return env;
}

export function buildProcessPlan({ adapter, secrets, useManagedRuntime, binaryPath }) {
  const env = buildProcessEnv({ adapter, secrets, useManagedRuntime });

  let authHeaderFile = null;
  let authHeaderDir = null;
  let ensureAuthHeaderFile = null;
  let cleanupAuthHeaderFile = null;

  if (secrets.gateway_bearer_file || secrets.gateway_bearer) {
    let rawBearer = secrets.gateway_bearer;
    if (rawBearer == null || rawBearer === '') {
      const validatedBearer = resolveContainedPath(
        secrets.gateway_bearer_file,
        'secrets.gateway_bearer_file'
      );
      rawBearer = fs.readFileSync(validatedBearer.file, 'utf8');
    }
    const headerValue = formatBearerHeaderValue(rawBearer);
    let authHeaderBaseDir;
    let authHeaderName;
    let staleCleanupSafeId = null;
    if (adapter?.status_file) {
      const validatedStatus = resolveContainedPath(adapter.status_file, 'adapter.status_file');
      const safeId = String(adapter.id || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
      const instanceToken = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      authHeaderBaseDir = path.dirname(validatedStatus.file);
      authHeaderName = `.gateway-auth-header-${safeId}-${instanceToken}`;
      authHeaderFile = path.resolve(authHeaderBaseDir, authHeaderName);
      staleCleanupSafeId = safeId;
    } else {
      const runtimeBase = path.resolve((process.env.XDG_RUNTIME_DIR || '').trim() || os.tmpdir());
      const instanceToken = `${process.pid}-${crypto.randomBytes(12).toString('hex')}`;
      authHeaderDir = path.resolve(runtimeBase, `commander-ingress-auth-${instanceToken}`);
      authHeaderBaseDir = authHeaderDir;
      authHeaderName = 'gateway-auth-header';
      authHeaderFile = path.resolve(authHeaderBaseDir, authHeaderName);
    }
    ensureAuthHeaderFile = () => {
      if (staleCleanupSafeId) {
        cleanupStaleHeaderFiles(authHeaderBaseDir, staleCleanupSafeId, authHeaderName);
      }
      let createdAuthDir = false;
      if (authHeaderDir) {
        createdAuthDir = ensurePrivateLeafDir(authHeaderDir);
      }
      try {
        return writePrivateHeaderFile(authHeaderBaseDir, authHeaderName, headerValue);
      } catch (error) {
        if (createdAuthDir && authHeaderDir) {
          try {
            fs.rmSync(authHeaderDir, { recursive: true, force: true });
          } catch {
            /* best-effort cleanup of partial auth directory */
          }
        }
        throw error;
      }
    };
    cleanupAuthHeaderFile = () => {
      if (authHeaderDir) {
        let stat;
        try {
          stat = fs.lstatSync(authHeaderDir);
        } catch (error) {
          if (error?.code === 'ENOENT') return;
          throw error;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) return;
        if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return;
      }
      const target = path.resolve(authHeaderBaseDir, authHeaderName);
      if (path.dirname(target) === authHeaderBaseDir) {
        fs.rmSync(target, { force: true });
      }
      if (authHeaderDir) fs.rmSync(authHeaderDir, { recursive: true, force: true });
    };
  }

  try {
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
  } catch (error) {
    try {
      cleanupAuthHeaderFile?.();
    } catch {
      /* best-effort cleanup before rethrowing */
    }
    throw error;
  }
}
