#!/usr/bin/env node
// TLC on Reconcile, then the four-row Rust holding test.
// Exit 0 when NativeCleared and NodeUntouched hold.
// TaskFollows is printed as a finding when it fails. Any other TLC failure exits 1.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const skill = path.resolve(here, '..');
const root = path.resolve(here, '../../../..');
const jar = process.env.TLA2TOOLS || '/tmp/tla2tools.jar';
const java = process.env.JAVA || 'java';

const supervise = fs.readFileSync(path.join(root, 'crates/commanderd/src/supervise.rs'), 'utf8');
if (!supervise.includes('ledger.reconcile_native_orphans()')) {
  console.error('source latch failed: run_stdio does not call reconcile_native_orphans');
  process.exit(1);
}
if (!fs.existsSync(jar)) {
  console.error(`TLC jar missing at ${jar}. Set TLA2TOOLS to tla2tools.jar (1.7.4).`);
  process.exit(1);
}

const meta = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-tlc-'));

function tlc(config) {
  const run = spawnSync(
    java,
    [
      '-jar',
      jar,
      '-metadir',
      meta,
      '-config',
      path.join(skill, config),
      path.join(skill, 'Reconcile.tla'),
    ],
    { cwd: skill, encoding: 'utf8' }
  );
  return { status: run.status, text: `${run.stdout || ''}\n${run.stderr || ''}` };
}

function violations(text) {
  return [...text.matchAll(/Invariant (\w+) is violated/g)].map((match) => match[1]);
}

const faithful = tlc('Reconcile.cfg');
const broken = violations(faithful.text);
const unexpected = broken.filter((name) => name !== 'TaskFollows');
if ((faithful.status !== 0 && broken.length === 0) || unexpected.length > 0) {
  console.error(faithful.text);
  console.error(
    unexpected.length > 0
      ? `unexpected invariant failure: ${unexpected.join(', ')}`
      : 'TLC failed without an invariant name'
  );
  process.exit(1);
}

const planted = tlc('ReconcileBroken.cfg');
const plantedViolations = violations(planted.text);
if (!plantedViolations.includes('NativeCleared')) {
  console.error(planted.text);
  console.error('broken config did not violate NativeCleared');
  process.exit(1);
}

if (broken.includes('TaskFollows')) {
  console.log(
    'FINDING TaskFollows: after reconcile_native_orphans a linked task can stay running beside a job that is exited or lost. The call only loses a task whose job it flipped on this call.'
  );
}

const cargo = spawnSync(
  'cargo',
  [
    'test',
    '-p',
    'commanderd',
    '--lib',
    'native_orphan_restart_matches_the_holding_rules',
    '--locked',
    '--',
    '--test-threads=1',
  ],
  { cwd: root, encoding: 'utf8' }
);
if (cargo.status !== 0) {
  console.error(cargo.stdout);
  console.error(cargo.stderr);
  process.exit(cargo.status || 1);
}

console.log(
  `ok NativeCleared NodeUntouched; broken config violates ${plantedViolations.join(', ')}`
);
