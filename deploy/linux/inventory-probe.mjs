#!/usr/bin/env node
// CHE-200 on-device inventory probe. Self-contained (Node >= 22 builtins only) so it can be
// piped to a device over `fleet-ssh bash HOST node --input-type=module -`. Read-only: it never
// starts, stops or reconfigures Commander or vendor Desktop Commander.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isIP } from 'node:net';
import { spawnSync } from 'node:child_process';

const SCHEMA_VERSION = 'fleet-inventory-probe/v1';
const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const HEALTH_TIMEOUT_MS = Number(process.env.COMMANDER_PROBE_HEALTH_TIMEOUT_MS || 3000);

const home = os.homedir();
const installRoot =
  process.env.COMMANDER_INSTALL_ROOT || path.join(home, '.local', 'share', 'chefgroep-commander');
const configRoot = path.join(
  process.env.XDG_CONFIG_HOME || path.join(home, '.config'),
  'chefgroep-commander'
);
const errors = [];

function readRegularText(file, limit) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('invalid probe file');
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    for (;;) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) return buffer.subarray(0, length).toString('utf8');
      length += count;
      if (length > limit) throw new Error('probe file too large');
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readConfigEnv(file) {
  const values = {};
  let text;
  try {
    text = readRegularText(file, 64 * 1024);
  } catch {
    return { present: false, values };
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line
      .slice(0, eq)
      .replace(/^export\s+/, '')
      .trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return { present: true, values };
}

function realpathOrNull(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

function shaFromReleasePath(releasePath) {
  if (!releasePath) return null;
  const base = path.basename(releasePath);
  return SHA_RE.test(base) ? base : null;
}

function readManifest(currentPath) {
  const manifestPath = path.join(currentPath, 'release-manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(readRegularText(manifestPath, 64 * 1024));
  } catch (error) {
    if (error?.code === 'ELOOP') {
      errors.push('release_manifest_is_symlink');
    } else {
      errors.push('release_manifest_unreadable');
    }
    return null;
  }
  if (manifest.product !== 'chefgroep-commander' || ![1, 2].includes(manifest.schema_version)) {
    errors.push('release_manifest_invalid');
    return null;
  }
  return manifest;
}

// The tarball digest is recorded by install-artifact.sh beside the release tree; the tree itself
// cannot reproduce it. Missing means "installed before the record existed": drift, not success.
function readArtifactDigest(sha) {
  const missing = { artifact_digest: null, artifact_digest_source: 'missing' };
  if (!sha) return missing;
  let text;
  try {
    text = readRegularText(path.join(installRoot, 'releases', `${sha}.artifact.sha256`), 256);
  } catch (error) {
    if (error?.code !== 'ENOENT') errors.push('artifact_digest_sidecar_unreadable');
    return missing;
  }
  const value = text.trim().toLowerCase();
  if (!DIGEST_RE.test(value)) {
    errors.push('artifact_digest_sidecar_invalid');
    return missing;
  }
  return { artifact_digest: value, artifact_digest_source: 'sidecar' };
}

function readRelease(currentPath) {
  if (!currentPath) return null;
  const manifest = readManifest(currentPath);
  if (!manifest) return null;
  const sha =
    typeof manifest.git_sha === 'string' && SHA_RE.test(manifest.git_sha) ? manifest.git_sha : null;
  return {
    version: typeof manifest.version === 'string' ? manifest.version : null,
    git_sha: sha,
    profile: manifest.schema_version === 2 ? 'native' : 'source',
    native_target: manifest.native_target || null,
    commanderd_sha256: DIGEST_RE.test(manifest.commanderd_sha256 || '')
      ? manifest.commanderd_sha256
      : null,
    ...readArtifactDigest(sha),
  };
}

function listStagedShas() {
  try {
    return fs
      .readdirSync(path.join(installRoot, 'releases'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && SHA_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function systemctlUser(args) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const env = { ...process.env };
  if (uid !== null && fs.existsSync(`/run/user/${uid}/bus`)) {
    env.XDG_RUNTIME_DIR = `/run/user/${uid}`;
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=/run/user/${uid}/bus`;
  }
  const result = spawnSync('systemctl', ['--user', ...args, 'chefgroep-commander.service'], {
    encoding: 'utf8',
    env,
    timeout: 5000,
  });
  if (result.error) return 'unavailable';
  const out = (result.stdout || '').trim();
  return out || 'unavailable';
}

function vendorRunning() {
  const result = spawnSync('pgrep', ['-f', 'desktop-commander/dist/index.js'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.error) return null;
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  return null;
}

function isLoopbackOrPrivate(host) {
  if (host === 'localhost') return true;
  const family = isIP(host);
  if (family === 4) {
    const octets = host.split('.').map(Number);
    return (
      octets[0] === 127 ||
      octets[0] === 10 ||
      (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168)
    );
  }
  if (family === 6) {
    const normalized = host.toLowerCase();
    return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd');
  }
  return false;
}

async function probeGateway(host, port) {
  const gateway = {
    host,
    port,
    reachable: false,
    ok: null,
    status: null,
    device_id: null,
    protocol_version: null,
    execution_mode: null,
    native_configured: null,
    native_available: null,
    release: null,
    degraded_reasons: [],
  };
  if (!isLoopbackOrPrivate(host)) {
    errors.push('gateway_host_not_private');
    return gateway;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const bracketed = host.includes(':') ? `[${host}]` : host;
    const response = await fetch(`http://${bracketed}:${port}/healthz`, {
      signal: controller.signal,
      redirect: 'error',
    });
    const body = await response.json();
    gateway.reachable = response.ok;
    gateway.ok = body.ok === true;
    gateway.status = typeof body.status === 'string' ? body.status : null;
    gateway.device_id = typeof body.device_id === 'string' ? body.device_id : null;
    gateway.protocol_version = body.protocol_version ?? null;
    const runtime = body.runtime || {};
    gateway.execution_mode = runtime.execution_mode || null;
    gateway.native_configured =
      typeof runtime.native?.configured === 'boolean' ? runtime.native.configured : null;
    gateway.native_available =
      typeof runtime.native?.available === 'boolean' ? runtime.native.available : null;
    if (
      SHA_RE.test(body.release?.source_sha || '') &&
      DIGEST_RE.test(body.release?.commanderd_sha256 || '')
    ) {
      gateway.release = {
        source_sha: body.release.source_sha,
        commanderd_sha256: body.release.commanderd_sha256,
      };
    }
    gateway.degraded_reasons = Array.isArray(runtime.degraded_reasons)
      ? runtime.degraded_reasons
      : [];
  } catch {
    gateway.reachable = false;
  } finally {
    clearTimeout(timer);
  }
  return gateway;
}

const config = readConfigEnv(path.join(configRoot, 'env'));
const currentPath = realpathOrNull(path.join(installRoot, 'current'));
const previousPath = realpathOrNull(path.join(installRoot, 'previous'));
const release = readRelease(currentPath);
const configuredDeviceId = config.values.COMMANDER_DEVICE_ID || null;
const gateway = await probeGateway(
  config.values.COMMANDER_HOST || '127.0.0.1',
  Number(config.values.COMMANDER_PORT || 18791)
);

const report = {
  schema_version: SCHEMA_VERSION,
  probed_at: new Date().toISOString(),
  host: {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  },
  device_id: {
    configured: configuredDeviceId,
    reported: gateway.device_id,
    consistent:
      configuredDeviceId && gateway.device_id ? configuredDeviceId === gateway.device_id : null,
  },
  config: { present: config.present },
  install: {
    root: installRoot,
    current: currentPath,
    current_sha: shaFromReleasePath(currentPath),
    previous_sha: shaFromReleasePath(previousPath),
    staged_shas: listStagedShas(),
  },
  release,
  service: { active: systemctlUser(['is-active']), enabled: systemctlUser(['is-enabled']) },
  gateway,
  vendor_desktop_commander: { running: vendorRunning() },
  errors,
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
