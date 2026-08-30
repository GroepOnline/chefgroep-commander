#!/usr/bin/env node
/**
 * CHE-200 assignment-ledger checks. Does not apply or mutate hosts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

function loadSchema() {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs/fleet-assignment.schema.json'), 'utf8'));
}

export function evaluateAssignment(entry) {
  const reasons = [];
  if (!entry || entry.schema_version !== 'fleet-assignment/v1') {
    reasons.push('invalid_schema_version');
    return { result: 'fail', reasons, promotion_blocked: true };
  }
  if (typeof entry.device_id !== 'string' || entry.device_id.trim() === '') {
    reasons.push('missing_device_id');
  }
  if (entry.observed?.health === 'offline') {
    reasons.push('offline_is_exception_not_success');
  }
  if (entry.desired?.native_profile) {
    const digestOk = typeof entry.observed?.artifact_digest === 'string'
      && entry.observed.artifact_digest === entry.desired.artifact_digest;
    if (!digestOk) reasons.push('native_profile_digest_mismatch_not_compatibility_success');
    if (!entry.observed?.source_sha || entry.observed.source_sha !== entry.desired.source_sha) {
      reasons.push('native_profile_source_mismatch');
    }
  }
  if (entry.desired?.artifact_digest && entry.observed?.artifact_digest
    && entry.desired.artifact_digest !== entry.observed.artifact_digest
    && entry.observed.health !== 'offline') {
    reasons.push('desired_observed_digest_mismatch');
  }
  const blocked = reasons.length > 0 || ['unhealthy', 'offline', 'drifted'].includes(entry.observed?.health);
  return {
    result: blocked ? 'fail' : 'pass',
    reasons,
    promotion_blocked: blocked,
  };
}

export function requiredSchemaKeys() {
  return loadSchema().required;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write('Usage: node scripts/fleet-assignment.mjs <entry.json>\n');
    process.exit(1);
  }
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = evaluateAssignment(entry);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.promotion_blocked ? 2 : 0);
}
