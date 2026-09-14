#!/usr/bin/env node
/**
 * CHE-200 fleet inventory collector. Runs the read-only on-device probe
 * (`deploy/linux/inventory-probe.mjs`) against every declared device, compares the observed
 * release identity with the desired release and emits a `fleet-inventory/v1` document built
 * from `fleet-assignment/v1` entries. It never installs, activates, restarts or retires anything.
 *
 * Offline/unreachable devices are exceptions, never success. Hostname is a label; the declared
 * `device_id` must match what the device reports.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateAssignment } from './fleet-assignment.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const PROBE_PATH = path.join(repoRoot, 'deploy', 'linux', 'inventory-probe.mjs');

export const INVENTORY_SCHEMA_VERSION = 'fleet-inventory/v1';
export const FLEET_SCHEMA_VERSION = 'fleet/v1';
export const DEFAULT_RINGS = ['canary', 'batch', 'fleet'];
export const DEFAULT_PROBE_COMMAND = 'fleet-ssh bash {target} node --input-type=module -';

const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const TARGET_RE = /^[A-Za-z0-9._@:-]+$/;
const DEVICE_ID_RE = /^[A-Za-z0-9._:-]+$/;

export class FleetInventoryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FleetInventoryError';
  }
}

export function loadFleet(spec) {
  if (!spec || spec.schema_version !== FLEET_SCHEMA_VERSION) {
    throw new FleetInventoryError(`fleet file must declare schema_version ${FLEET_SCHEMA_VERSION}`);
  }
  const rings = Array.isArray(spec.rings) && spec.rings.length ? spec.rings : DEFAULT_RINGS;
  if (rings.some((ring) => typeof ring !== 'string' || !ring.trim())) {
    throw new FleetInventoryError('fleet rings must be non-empty strings');
  }
  if (!Array.isArray(spec.devices) || spec.devices.length === 0) {
    throw new FleetInventoryError('fleet file declares no devices');
  }
  const seen = new Set();
  const devices = spec.devices.map((device, index) => {
    if (typeof device?.device_id !== 'string' || !DEVICE_ID_RE.test(device.device_id)) {
      throw new FleetInventoryError(`device[${index}] has no valid device_id`);
    }
    if (seen.has(device.device_id)) {
      throw new FleetInventoryError(`duplicate device_id ${device.device_id}`);
    }
    seen.add(device.device_id);
    if (typeof device.target !== 'string' || !TARGET_RE.test(device.target)) {
      throw new FleetInventoryError(`device ${device.device_id} has no valid target`);
    }
    if (typeof device.ring !== 'string' || !rings.includes(device.ring)) {
      throw new FleetInventoryError(
        `device ${device.device_id} ring must be one of ${rings.join(', ')}`
      );
    }
    return {
      device_id: device.device_id,
      target: device.target,
      ring: device.ring,
      label: typeof device.label === 'string' ? device.label : device.target,
    };
  });
  return { rings, devices };
}

export function normalizeDesired(input) {
  const sourceSha = String(input?.source_sha || '').toLowerCase();
  const artifactDigest = String(input?.artifact_digest || '').toLowerCase();
  if (!SHA_RE.test(sourceSha))
    throw new FleetInventoryError('desired source_sha must be 40 hex characters');
  if (!DIGEST_RE.test(artifactDigest))
    throw new FleetInventoryError('desired artifact_digest must be 64 hex characters');
  const rollbackSha = input?.rollback_source_sha
    ? String(input.rollback_source_sha).toLowerCase()
    : null;
  if (rollbackSha !== null && !SHA_RE.test(rollbackSha)) {
    throw new FleetInventoryError('desired rollback_source_sha must be 40 hex characters');
  }
  return {
    version:
      typeof input?.version === 'string' && input.version.trim() ? input.version.trim() : null,
    source_sha: sourceSha,
    artifact_digest: artifactDigest,
    native_profile: input?.native_profile !== false,
    rollback_source_sha: rollbackSha,
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validProbe(probe) {
  return isRecord(probe) && probe.schema_version === 'fleet-inventory-probe/v1';
}

function emptyDetail() {
  return {
    hostname: null,
    probed_at: null,
    version: null,
    profile: null,
    artifact_digest_source: null,
    service_active: null,
    gateway_reachable: null,
    gateway_status: null,
    execution_mode: null,
    runtime_source_sha: null,
    vendor_desktop_commander_running: null,
    previous_sha: null,
    staged_shas: [],
    reported_device_id: null,
    probe_errors: [],
  };
}

function detailFromProbe(probe, release) {
  return {
    hostname: probe.host?.hostname ?? null,
    probed_at: probe.probed_at ?? null,
    version: release?.version ?? null,
    profile: release?.profile ?? null,
    artifact_digest_source: release?.artifact_digest_source ?? null,
    service_active: probe.service?.active ?? null,
    gateway_reachable: probe.gateway?.reachable === true,
    gateway_status: probe.gateway?.status ?? null,
    execution_mode: probe.gateway?.execution_mode ?? null,
    runtime_source_sha: probe.gateway?.release?.source_sha ?? null,
    vendor_desktop_commander_running: probe.vendor_desktop_commander?.running ?? null,
    previous_sha: probe.install?.previous_sha ?? null,
    staged_shas: Array.isArray(probe.install?.staged_shas) ? probe.install.staged_shas : [],
    reported_device_id: probe.gateway?.device_id ?? probe.device_id?.configured ?? null,
    probe_errors: Array.isArray(probe.errors) ? probe.errors : [],
  };
}

function identityReasons(probe, deviceId) {
  const configured = probe.device_id?.configured || null;
  const reported = probe.gateway?.device_id || null;
  const reasons = [];
  if (!configured && !reported) reasons.push('device_id_unverified');
  if (reported !== deviceId) {
    reasons.push(reported ? 'device_id_mismatch' : 'gateway_device_id_unverified');
  }
  if (configured && configured !== deviceId) reasons.push('device_id_mismatch');
  if (probe.device_id?.consistent === false) {
    reasons.push('device_id_inconsistent_between_config_and_gateway');
  }
  return reasons;
}

function observedRelease(release) {
  const sourceSha = release?.git_sha && SHA_RE.test(release.git_sha) ? release.git_sha : null;
  const artifactDigest =
    release?.artifact_digest && DIGEST_RE.test(release.artifact_digest)
      ? release.artifact_digest
      : null;
  return { sourceSha, artifactDigest };
}

function healthAndClassification({ probe, release, detail, desired, sourceSha, artifactDigest }) {
  const reasons = [];
  const running = detail.gateway_reachable && probe.gateway?.ok === true;
  let onDesired = sourceSha === desired.source_sha && artifactDigest === desired.artifact_digest;
  let health = 'healthy';
  let classification = 'on_desired';
  if (!release) {
    health = 'unhealthy';
    classification = detail.vendor_desktop_commander_running ? 'vendor_only' : 'not_installed';
    reasons.push('commander_release_not_installed');
  } else if (!running) {
    health = 'unhealthy';
    classification = 'unhealthy';
    reasons.push(detail.gateway_reachable ? 'gateway_not_ok' : 'gateway_unreachable');
  } else if (!onDesired) {
    health = 'drifted';
    classification = sourceSha === desired.source_sha ? 'digest_drift' : 'behind';
    if (classification === 'digest_drift' && artifactDigest === null)
      reasons.push('artifact_digest_unrecorded');
  } else if (probe.gateway?.status === 'degraded') {
    health = 'degraded';
    reasons.push('gateway_status_degraded');
  } else if (probe.gateway?.status !== 'healthy') {
    health = 'unhealthy';
    reasons.push('gateway_status_not_healthy');
  }
  if (release && running) {
    if (
      !probe.gateway?.release ||
      !SHA_RE.test(probe.gateway.release.source_sha || '') ||
      !DIGEST_RE.test(probe.gateway.release.commanderd_sha256 || '') ||
      !DIGEST_RE.test(release.commanderd_sha256 || '')
    ) {
      reasons.push('runtime_release_unverified');
    } else if (
      probe.gateway.release.source_sha !== sourceSha ||
      probe.gateway.release.commanderd_sha256 !== release.commanderd_sha256
    ) {
      reasons.push('runtime_release_mismatch');
    }
    if (probe.install?.current_sha !== sourceSha) reasons.push('installed_release_path_mismatch');
    if (
      reasons.some((reason) =>
        [
          'runtime_release_unverified',
          'runtime_release_mismatch',
          'installed_release_path_mismatch',
        ].includes(reason)
      )
    ) {
      onDesired = false;
      health = 'unhealthy';
      classification = 'unhealthy';
    }
  }
  if (desired.native_profile && release) {
    if (detail.execution_mode !== 'native') reasons.push('execution_mode_not_native');
    if (probe.gateway?.native_configured !== true) reasons.push('native_not_configured');
    if (probe.gateway?.native_available !== true) reasons.push('native_not_available');
    if (detail.profile !== 'native') reasons.push('release_profile_not_native');
  }
  if (classification === 'on_desired') {
    if (detail.vendor_desktop_commander_running === true) {
      reasons.push('vendor_desktop_commander_still_running');
    } else if (detail.vendor_desktop_commander_running !== false) {
      reasons.push('vendor_desktop_commander_state_unverified');
    }
  }
  return { health, classification, onDesired, reasons };
}

function assignmentState({ onDesired, detail, desired }) {
  if (onDesired) return 'activated';
  if (detail.previous_sha === desired.source_sha) return 'rolled_back';
  if (detail.staged_shas.includes(desired.source_sha)) return 'staged';
  return 'preflight';
}

function deviceRecord(
  device,
  desired,
  { connectivity, classification, observed, state, detail, reasons, probeError }
) {
  const assignment = {
    schema_version: 'fleet-assignment/v1',
    device_id: device.device_id,
    desired: {
      source_sha: desired.source_sha,
      artifact_digest: desired.artifact_digest,
      native_profile: desired.native_profile,
    },
    observed,
    state,
    abort_class: null,
  };
  const evaluation = evaluateAssignment(assignment);
  const promotionBlocked = evaluation.promotion_blocked || reasons.length > 0;
  assignment.abort_class = promotionBlocked ? classification : null;
  return {
    device_id: device.device_id,
    target: device.target,
    ring: device.ring,
    label: device.label,
    connectivity,
    classification,
    assignment,
    evaluation: {
      result: promotionBlocked ? 'fail' : evaluation.result,
      reasons: [...new Set([...evaluation.reasons, ...reasons])],
      promotion_blocked: promotionBlocked,
    },
    observed_detail: detail,
    probe_error: probeError,
  };
}

/**
 * Map one device declaration plus its probe outcome to a fleet-inventory device record.
 * `probeResult` is `{ ok: true, probe }` or `{ ok: false, error }`.
 */
export function classifyDevice(device, desired, probeResult) {
  if (!probeResult?.ok || !validProbe(probeResult.probe)) {
    return deviceRecord(device, desired, {
      connectivity: 'unreachable',
      classification: 'offline',
      observed: { source_sha: null, artifact_digest: null, health: 'offline' },
      state: 'exception',
      detail: emptyDetail(),
      reasons: ['probe_unreachable'],
      probeError: probeResult?.error || 'probe_output_invalid',
    });
  }
  const probe = probeResult.probe;
  const release = isRecord(probe.release) ? probe.release : null;
  const detail = detailFromProbe(probe, release);
  const { sourceSha, artifactDigest } = observedRelease(release);
  const identity = identityReasons(probe, device.device_id);
  const verdict = healthAndClassification({
    probe,
    release,
    detail,
    desired,
    sourceSha,
    artifactDigest,
  });
  const classification = identity.includes('device_id_mismatch')
    ? 'identity_mismatch'
    : verdict.classification;
  return deviceRecord(device, desired, {
    connectivity: 'online',
    classification,
    observed: { source_sha: sourceSha, artifact_digest: artifactDigest, health: verdict.health },
    state: assignmentState({ onDesired: verdict.onDesired, detail, desired }),
    detail,
    reasons: [...identity, ...verdict.reasons],
    probeError: null,
  });
}

export function buildInventory({ fleet, desired, probeResults, now = new Date() }) {
  const devices = fleet.devices.map((device) =>
    classifyDevice(device, desired, probeResults.get(device.device_id))
  );
  const rings = [];
  let previousRingsClear = true;
  for (const name of fleet.rings) {
    const members = devices.filter((device) => device.ring === name);
    const blocked = members.filter((device) => device.evaluation.promotion_blocked);
    const ring = {
      name,
      devices: members.length,
      on_desired: members.filter((device) => device.classification === 'on_desired').length,
      offline: members.filter((device) => device.connectivity !== 'online').length,
      blocked: blocked.map((device) => device.device_id),
      promotion_blocked: members.length > 0 && blocked.length > 0,
      entry_allowed: previousRingsClear,
    };
    rings.push(ring);
    if (members.length > 0 && (blocked.length > 0 || ring.on_desired !== members.length))
      previousRingsClear = false;
  }
  const count = (predicate) => devices.filter(predicate).length;
  const exceptions = devices
    .filter((device) => device.evaluation.promotion_blocked)
    .map((device) => device.device_id);
  const online = devices.filter((device) => device.connectivity === 'online');
  const summary = {
    total: devices.length,
    online: online.length,
    offline: count((device) => device.connectivity !== 'online'),
    on_desired: count((device) => device.classification === 'on_desired'),
    behind: count((device) => device.classification === 'behind'),
    digest_drift: count((device) => device.classification === 'digest_drift'),
    unhealthy: count((device) => device.classification === 'unhealthy'),
    not_installed: count((device) =>
      ['not_installed', 'vendor_only'].includes(device.classification)
    ),
    identity_mismatch: count((device) => device.classification === 'identity_mismatch'),
    vendor_running: count(
      (device) => device.observed_detail.vendor_desktop_commander_running === true
    ),
    promotion_blocked: exceptions.length > 0,
    converged:
      devices.length > 0 &&
      exceptions.length === 0 &&
      online.length === devices.length &&
      devices.every((device) => device.classification === 'on_desired'),
    exceptions,
  };
  return {
    schema_version: INVENTORY_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    desired,
    rings,
    summary,
    devices,
  };
}

function splitCommand(template) {
  const tokens = template.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  return tokens.map((token) => token.replace(/^(["'])(.*)\1$/, '$2'));
}

export function runProbe(device, { probeCommand, local, timeoutMs }) {
  const probeSource = fs.readFileSync(PROBE_PATH, 'utf8');
  let argv;
  let input;
  if (local) {
    argv = [process.execPath, PROBE_PATH];
    input = undefined;
  } else {
    argv = splitCommand(probeCommand).map((token) => token.replaceAll('{target}', device.target));
    input = probeSource;
  }
  if (argv.length === 0) return { ok: false, error: 'probe_command_empty' };
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8',
    input,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: process.env,
  });
  if (result.error)
    return { ok: false, error: `probe_spawn_failed:${result.error.code || result.error.message}` };
  if (result.status !== 0) return { ok: false, error: `probe_exit_${result.status ?? 'signal'}` };
  try {
    const probe = JSON.parse(result.stdout);
    if (!validProbe(probe)) return { ok: false, error: 'probe_output_invalid' };
    return { ok: true, probe };
  } catch {
    return { ok: false, error: 'probe_output_invalid' };
  }
}

function parseArgs(argv) {
  const args = {
    probeCommand: DEFAULT_PROBE_COMMAND,
    timeoutMs: 20000,
    nativeProfile: true,
    local: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new FleetInventoryError(`${arg} requires a value`);
      return argv[i];
    };
    switch (arg) {
      case '--fleet':
        args.fleet = next();
        break;
      case '--desired-sha':
        args.desiredSha = next();
        break;
      case '--desired-digest':
        args.desiredDigest = next();
        break;
      case '--desired-version':
        args.desiredVersion = next();
        break;
      case '--rollback-sha':
        args.rollbackSha = next();
        break;
      case '--source-profile':
        args.nativeProfile = false;
        break;
      case '--probe-cmd':
        args.probeCommand = next();
        break;
      case '--local':
        args.local = true;
        break;
      case '--timeout-ms':
        args.timeoutMs = Number(next());
        break;
      case '--out':
        args.out = next();
        break;
      default:
        throw new FleetInventoryError(`unknown argument ${arg}`);
    }
  }
  if (!args.fleet) throw new FleetInventoryError('--fleet <fleet.json> is required');
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)
    throw new FleetInventoryError('--timeout-ms must be positive');
  return args;
}

export function main(argv) {
  const args = parseArgs(argv);
  const fleet = loadFleet(JSON.parse(fs.readFileSync(args.fleet, 'utf8')));
  const desired = normalizeDesired({
    version: args.desiredVersion,
    source_sha: args.desiredSha,
    artifact_digest: args.desiredDigest,
    native_profile: args.nativeProfile,
    rollback_source_sha: args.rollbackSha,
  });
  const probeResults = new Map();
  for (const device of fleet.devices) {
    probeResults.set(device.device_id, runProbe(device, args));
  }
  const inventory = buildInventory({ fleet, desired, probeResults });
  const text = `${JSON.stringify(inventory, null, 2)}\n`;
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, text);
  }
  process.stdout.write(text);
  return inventory.summary.promotion_blocked ? 2 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    if (error instanceof FleetInventoryError || error instanceof SyntaxError) {
      process.stderr.write(`fleet-inventory: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
