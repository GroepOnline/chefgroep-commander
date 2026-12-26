#!/usr/bin/env node
/**
 * Static and --live Cloudflare Worker hardening validator for chefgroep-commander.
 *
 * Exit codes:
 *   0  no drift; every security guard is satisfied
 *   1  drift: a value differs from or is absent in the current configuration
 *   2  usage or parse error, or invalid policy
 *   3  guard violation: a security control is switched off or missing
 */

import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FLEET_SCHEMA = 'chefgroep-cloudflare-workers-hardening/1.0';
export const VALID_DEPLOYMENT_STATUSES = new Set([
  'deployed',
  'planned',
  'archived',
  'loopback_only',
  'disabled',
]);
const NON_DEPLOYED_STATUSES = new Set(['planned', 'archived', 'loopback_only', 'disabled']);
export const EXIT_OK = 0;
export const EXIT_DRIFT = 1;
export const EXIT_USAGE = 2;
export const EXIT_GUARD = 3;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_POLICY = resolve(ROOT, 'config/cloudflare-workers-hardening.v1.json');
const MISSING = Symbol('MISSING');

export function stripJsonc(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === '"') break;
      }
      continue;
    }
    if (source.startsWith('//', i)) {
      const nl = source.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) throw new Error('unterminated /* comment');
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  let cleaned = '';
  i = 0;
  while (i < out.length) {
    const ch = out[i];
    if (ch === '"') {
      cleaned += ch;
      i += 1;
      while (i < out.length) {
        const c = out[i];
        cleaned += c;
        if (c === '\\' && i + 1 < out.length) {
          cleaned += out[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === '"') break;
      }
      continue;
    }
    if (ch === ',') {
      const next = out.slice(i + 1).trimStart()[0];
      if (next === '}' || next === ']') {
        i += 1;
        continue;
      }
    }
    cleaned += ch;
    i += 1;
  }
  return cleaned;
}

export function lookup(doc, path) {
  let node = doc;
  for (const part of path.split('.')) {
    if (node && typeof node === 'object' && !Array.isArray(node) && Object.hasOwn(node, part)) {
      node = node[part];
    } else if (Array.isArray(node) && /^\d+$/.test(part) && Number(part) < node.length) {
      node = node[Number(part)];
    } else {
      return MISSING;
    }
  }
  return node;
}

export function reconcileWorker(worker, current) {
  const findings = [];
  for (const entry of worker.settings) {
    const found = lookup(current, entry.path);
    const allowed = entry.allowed;
    if (found === MISSING) {
      findings.push({
        kind: entry.guard ? 'guard' : 'drift',
        path: entry.path,
        want: entry.value,
        got: null,
        why: 'absent in current configuration',
      });
      continue;
    }
    if (JSON.stringify(found) !== JSON.stringify(entry.value)) {
      findings.push({
        kind: entry.guard ? 'guard' : 'drift',
        path: entry.path,
        want: entry.value,
        got: found,
        why: entry.why,
      });
      continue;
    }
    if (Array.isArray(allowed) && !allowed.some((v) => JSON.stringify(v) === JSON.stringify(found))) {
      findings.push({
        kind: 'guard',
        path: entry.path,
        want: entry.value,
        got: found,
        why: entry.why,
      });
    }
  }
  return findings;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function resolveLiveWorkers(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('live data must be a JSON object');
  }
  if (!Object.hasOwn(raw, 'workers')) {
    return raw;
  }
  if (!isPlainObject(raw.workers)) {
    throw new Error('live data "workers" field must be a non-null JSON object');
  }
  const hasEnvelopeSchema = typeof raw.schema === 'string';
  const workersValueLooksLikeSingleWorker =
    !hasEnvelopeSchema &&
    Object.values(raw.workers).some((value) => !isPlainObject(value));
  if (workersValueLooksLikeSingleWorker) {
    return raw;
  }
  return raw.workers;
}

export function runCheck(argv = process.argv.slice(2)) {
  let policyArg = DEFAULT_POLICY;
  let liveArg = null;
  let jsonMode = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--check') continue;
    if (token === '--json') {
      jsonMode = true;
      continue;
    }
    if (token === '--policy' && i + 1 < argv.length) {
      policyArg = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === '--live' && i + 1 < argv.length) {
      liveArg = argv[i + 1];
      i += 1;
      continue;
    }
    console.error(`check-wrangler-hardening: ERROR: unknown argument ${token}`);
    return EXIT_USAGE;
  }

  let policy;
  try {
    const policyPath = isAbsolute(policyArg) ? policyArg : resolve(ROOT, policyArg);
    policy = JSON.parse(readFileSync(policyPath, 'utf8'));
    if (policy.schema !== FLEET_SCHEMA || !Array.isArray(policy.workers) || policy.workers.length === 0) {
      throw new Error(`policy must use schema ${FLEET_SCHEMA} with non-empty workers`);
    }
    for (const worker of policy.workers) {
      if (!isPlainObject(worker) || typeof worker.name !== 'string' || !worker.name.trim()) {
        throw new Error('policy worker must be an object with a non-empty name');
      }
      const status = Object.hasOwn(worker, 'deployment_status') ? worker.deployment_status : 'deployed';
      if (typeof status !== 'string' || !VALID_DEPLOYMENT_STATUSES.has(status)) {
        throw new Error(
          `${worker.name}: invalid deployment_status ${JSON.stringify(status)}; expected one of ${[...VALID_DEPLOYMENT_STATUSES].join(', ')}`
        );
      }
    }
  } catch (err) {
    console.error(`check-wrangler-hardening: ERROR: ${err.message}`);
    return EXIT_USAGE;
  }

  let liveWorkers = null;
  if (liveArg) {
    try {
      const livePath = isAbsolute(liveArg) ? liveArg : resolve(ROOT, liveArg);
      const raw = JSON.parse(readFileSync(livePath, 'utf8'));
      liveWorkers = resolveLiveWorkers(raw);
    } catch (err) {
      console.error(`check-wrangler-hardening: ERROR: ${err.message}`);
      return EXIT_USAGE;
    }
  }

  let totalDrift = 0;
  let totalGuards = 0;
  const reports = [];

  for (const worker of policy.workers) {
    let findings = [];
    const status = Object.hasOwn(worker, 'deployment_status') ? worker.deployment_status : 'deployed';
    if (liveWorkers) {
      const liveEntry = Object.hasOwn(liveWorkers, worker.name) ? liveWorkers[worker.name] : null;
      if (NON_DEPLOYED_STATUSES.has(status)) {
        findings = liveEntry ? reconcileWorker(worker, liveEntry) : [];
      } else if (!liveEntry) {
        findings = [{
          kind: 'guard',
          path: 'worker.deployed',
          want: worker.name,
          got: null,
          why: 'deployed Worker missing from live Cloudflare account',
        }];
      } else {
        findings = reconcileWorker(worker, liveEntry);
      }
    } else {
      try {
        const targetPath = isAbsolute(worker.target) ? worker.target : resolve(ROOT, worker.target);
        const doc = JSON.parse(stripJsonc(readFileSync(targetPath, 'utf8')));
        findings = reconcileWorker(worker, doc);
      } catch (err) {
        console.error(`check-wrangler-hardening: ERROR: ${err.message}`);
        return EXIT_USAGE;
      }
    }
    const guards = findings.filter((f) => f.kind === 'guard');
    const drift = findings.filter((f) => f.kind === 'drift');
    totalGuards += guards.length;
    totalDrift += drift.length;
    reports.push({ name: worker.name, target: worker.target, deployment_status: status, findings });
  }

  const code = totalGuards > 0 ? EXIT_GUARD : totalDrift > 0 ? EXIT_DRIFT : EXIT_OK;
  const label = code === EXIT_OK ? 'OK' : code === EXIT_DRIFT ? 'DRIFT' : 'GUARD-VIOLATION';
  if (jsonMode) {
    console.log(JSON.stringify({
      ok: code === EXIT_OK,
      exit_code: code,
      workers: reports,
      drift: totalDrift,
      guard_violations: totalGuards,
    }, null, 2));
  } else {
    for (const item of reports) {
      for (const f of item.findings) {
        const line = `check-wrangler-hardening: ${item.name} ${f.kind.toUpperCase()} ${f.path} want=${JSON.stringify(f.want)} got=${JSON.stringify(f.got)} — ${f.why}`;
        if (f.kind === 'guard') console.error(line);
        else console.log(line);
      }
    }
    console.log(`check-wrangler-hardening: workers=${reports.length} drift=${totalDrift} guard_violations=${totalGuards} exit=${code} ${label}`);
  }
  return code;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exit(runCheck());
}
