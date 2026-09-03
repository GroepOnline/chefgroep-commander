#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AuditStore } from '../packages/audit/src/index.js';

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

const dbPath = arg("path");
if (!dbPath) {
  process.stderr.write(
    "Usage: node scripts/audit-executions.mjs --path <audit.sqlite> [--adapter rdc] [--repo owner/repo] [--device dev] [--principal id] [--limit 20]\n"
  );
  process.exit(1);
}

const resolved = path.resolve(dbPath);
let stat;
try {
  stat = fs.statSync(resolved);
} catch {
  process.stderr.write(`audit database does not exist: ${resolved}\n`);
  process.exit(2);
}
if (!stat.isFile()) {
  process.stderr.write(`audit database is not a regular file: ${resolved}\n`);
  process.exit(2);
}
const filter = {
  adapter: arg("adapter"),
  repo: arg("repo"),
  device_id: arg("device"),
  principal: arg("principal"),
};
const limit = Number(arg("limit") || 20);
if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
  process.stderr.write('limit must be an integer between 1 and 1000\n');
  process.exit(2);
}
const store = new AuditStore({ path: resolved });
try {
  const executions = store.listExecutions({ ...filter, limit }).map((item) => ({
    audit_id: item.audit_id,
    ts: item.ts,
    adapter: item.adapter,
    device_id: item.device_id,
    session_id: item.session_id,
    job_id: item.job_id,
    principal: item.principal,
    correlation_id: item.correlation_id,
    intent: item.intent,
    repo: item.repo,
    cwd: item.cwd,
    duration_ms: item.duration_ms,
    status: item.status,
    command_sha256: item.command_sha256,
    capabilities: item.capabilities,
  }));
  process.stdout.write(
    `${JSON.stringify({ filter, count: store.countExecutions(filter), executions }, null, 2)}\n`
  );
} finally {
  store.close();
}
