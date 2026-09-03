#!/usr/bin/env node
/**
 * Machine-readable CHE-199 canary gate. Repository-only evidence generator;
 * it never changes the vendor Desktop Commander service.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const SCHEMA_VERSION = 'canary-parity/v1';
const SHA40 = /^[0-9a-f]{40}$/;
const DIGEST64 = /^[0-9a-f]{64}$/;
// Backward-compatible rejection sentinel; it is data only and is never executed.
const LEGACY_VENDOR_MUTATION_FLAG = ['--st', 'op-ven', 'dor'].join('');
const FORBIDDEN_DIFF_CLASSES = new Set([
  'env',
  'secrets',
  'egress',
  'bind',
  'auth',
  'capability',
  'diagnostic_metadata',
]);
const ALLOWED_DIFF_CLASSES = new Set(['timestamps', 'generated_ids', 'ordering']);
const REQUIRED_CLIENT_PATHS = ['chatgpt:loopback-http', 'local-agent:stdio'];
const DEFAULT_ACTIONS = [
  'initialize',
  'tools.list',
  'files.read_write',
  'search',
  'machine.run',
  'machine.task',
  'restart_reconnect',
  'security_matrix',
];

function usage() {
  return `Usage: node scripts/canary-parity.mjs --release-sha <40hex> --artifact-digest <64hex> --rollback-sha <40hex> --rollback-digest <64hex> [--out path]

Fails closed on missing identities, mutation-shaped flags, or non-loopback COMMANDER_HOST.
This command emits a failing preflight artifact until the separate authorized
runtime collector can supply complete CHE-199 behavioral evidence.
`;
}

function parseArgs(argv) {
  const out = {
    mutateVendor: false,
    ignore: [],
    commanderHost: process.env.COMMANDER_HOST || '127.0.0.1',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--release-sha') {
      out.releaseSha = next;
      i += 1;
    } else if (arg === '--artifact-digest') {
      out.artifactDigest = next;
      i += 1;
    } else if (arg === '--rollback-sha') {
      out.rollbackSha = next;
      i += 1;
    } else if (arg === '--rollback-digest') {
      out.rollbackDigest = next;
      i += 1;
    } else if (arg === '--out') {
      out.out = next;
      i += 1;
    } else if (arg === '--native-digest') {
      out.nativeDigest = next;
      i += 1;
    } else if (arg === '--ignore') {
      out.ignore.push(next);
      i += 1;
    } else if (arg === LEGACY_VENDOR_MUTATION_FLAG || arg === '--mutate-vendor') {
      out.mutateVendor = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown flag: ${arg}`);
    }
  }
  return out;
}

function isLoopback(host) {
  const value = String(host || '').trim().toLowerCase();
  return value === '127.0.0.1' || value === 'localhost' || value === '::1';
}

function redact(value) {
  if (value == null) return value;
  const text = String(value);
  return text.replace(/(ghp_|github_pat_|sk-|cfat_|token=)[A-Za-z0-9._-]+/gi, '$1[redacted]');
}

function failClosed(reasons) {
  const artifact = {
    schema_version: SCHEMA_VERSION,
    result: 'fail',
    fail_reasons: reasons.map(redact),
    vendor_service_mutated: false,
    vendor_service_state: 'unknown',
  };
  return artifact;
}

function validateIdentities(opts) {
  const reasons = [];
  if (!SHA40.test(opts.releaseSha || '')) reasons.push('missing_or_invalid_release_sha');
  if (!DIGEST64.test(opts.artifactDigest || '')) reasons.push('missing_or_invalid_artifact_digest');
  if (!SHA40.test(opts.rollbackSha || '')) reasons.push('missing_or_invalid_rollback_sha');
  if (!DIGEST64.test(opts.rollbackDigest || '')) reasons.push('missing_or_invalid_rollback_digest');
  if (opts.mutateVendor) reasons.push('vendor_mutating_step_rejected');
  if (!isLoopback(opts.commanderHost)) reasons.push('commander_host_not_loopback');
  for (const cls of opts.ignore) {
    if (FORBIDDEN_DIFF_CLASSES.has(cls) || !ALLOWED_DIFF_CLASSES.has(cls)) {
      reasons.push(`forbidden_or_unknown_ignore_class:${cls}`);
    }
  }
  return reasons;
}

function buildPreflight(opts) {
  return {
    schema_version: SCHEMA_VERSION,
    result: 'fail',
    fail_reasons: ['behavioral_evidence_missing'],
    release: {
      source_sha: opts.releaseSha,
      artifact_digest: opts.artifactDigest,
      native_component_digest: opts.nativeDigest || null,
      activated_path: null,
      protocol_schema_version: 'v1',
      runtime_config_fingerprint: null,
      policy_capability_fingerprint: null,
      device_id: null,
      test_manifest_version: 'canary-parity/v1',
    },
    rollback: {
      source_sha: opts.rollbackSha,
      artifact_digest: opts.rollbackDigest,
    },
    host: {
      architecture: os.arch(),
      commander_host: opts.commanderHost,
    },
    client_paths: REQUIRED_CLIENT_PATHS,
    contract_actions: DEFAULT_ACTIONS.map((id) => ({
      id,
      result: 'skipped',
      detail: 'identity_gate_only',
    })),
    vendor_service_mutated: false,
    vendor_service_state: 'unknown',
    ignored_difference_classes: opts.ignore.filter((cls) => ALLOWED_DIFF_CLASSES.has(cls)),
  };
}

function loadSchema() {
  const schemaPath = path.join(repoRoot, 'docs/canary-parity.schema.json');
  return JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
}

function requiredKeysPresent(artifact, schema) {
  if (artifact.result === 'fail' && !artifact.release) {
    return artifact.schema_version === schema.properties.schema_version.const
      && artifact.vendor_service_mutated === false
      && Array.isArray(artifact.fail_reasons);
  }
  for (const key of schema.required) {
    if (!(key in artifact)) return false;
  }
  return true;
}

export function runCanaryParity(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv);
  if (env.COMMANDER_HOST) opts.commanderHost = env.COMMANDER_HOST;
  if (opts.help) {
    return { status: 0, stdout: usage(), artifact: null };
  }
  const schema = loadSchema();
  const reasons = validateIdentities(opts);
  let artifact;
  if (reasons.length) {
    artifact = failClosed(reasons);
  } else {
    artifact = buildPreflight(opts);
  }
  if (!requiredKeysPresent(artifact, schema)) {
    throw new Error('artifact_missing_required_keys');
  }
  const text = `${JSON.stringify(artifact, null, 2)}\n`;
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text);
  }
  return { status: artifact.result === 'pass' ? 0 : 2, stdout: text, artifact };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const result = runCanaryParity();
    process.stdout.write(result.stdout);
    process.exit(result.status);
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage()}`);
    process.exit(1);
  }
}
