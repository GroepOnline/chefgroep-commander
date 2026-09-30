#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [file, fallbackJobsDirArg] = process.argv.slice(2);
if (!file) {
  console.error('usage: ensure-runtime-env.mjs FILE [fallback-jobs-dir]');
  process.exit(2);
}
const home = process.env.HOME || '';
const fallbackJobsDir = fallbackJobsDirArg || path.join(home, '.local/state/chefgroep-commander/jobs');
const durableDeviceId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const original = fs.readFileSync(file, 'utf8');
let lines = original.split(/\r?\n/);
if (lines.at(-1) === '') lines = lines.slice(0, -1);

function valueFor(key) {
  const prefix = `${key}=`;
  const line = lines.find((entry) => entry.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : '';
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
console.log(`device_identity_source=${source}`);
console.log(`jobs_dir_added=${jobsAdded}`);
