#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasStartupReconcile } from './source-latch.mjs';
import { reconcileFingerprint, RECONCILE_SKILL } from '../../../../scripts/commanderd-evidence.mjs';

const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(skill, '../../..');
const TLA_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const RUST_TEST = 'runtime::tests::native_orphan_restart_matches_the_holding_rules';
const RUST_CHECKS = [
  ['--lib', RUST_TEST],
  ['--lib', 'process::tests::exit_observation_keeps_the_child_waitable_until_cleanup'],
  ['--lib', 'process::tests::an_unexpectedly_reaped_child_blocks_new_work'],
  ['--lib', 'process::tests::a_waitable_child_in_another_group_does_not_authorize_a_group_signal'],
  ['--lib', 'runtime::tests::native_restart_never_signals_a_historical_process_group'],
  ['--test', 'startup_quarantine', 'startup_quarantine_persists_and_blocks_fresh_work'],
];

export function violations(text) {
  return [...text.matchAll(/Invariant (\w+) is violated/g)].map((match) => match[1]);
}

export function assertTlcResult(run, expectedViolation) {
  const text = `${run.stdout || ''}\n${run.stderr || ''}`;
  if (run.error || run.status === null)
    throw new Error(`TLC execution failed: ${run.error?.message || run.signal}`);
  const broken = violations(text);
  if (expectedViolation) {
    if (run.status !== 12 || broken.length !== 1 || broken[0] !== expectedViolation)
      throw new Error(`planted model must violate ${expectedViolation} with TLC exit 12\n${text}`);
  } else if (
    run.status !== 0 ||
    broken.length ||
    !text.includes('Model checking completed. No error has been found.')
  ) {
    throw new Error(`faithful model failed\n${text}`);
  }
  return text;
}

export function assertRustResult(run, name = RUST_TEST) {
  const text = `${run.stdout || ''}\n${run.stderr || ''}`;
  if (
    run.error ||
    run.status !== 0 ||
    !/test result: ok\. 1 passed; 0 failed;/.test(text) ||
    !text.includes(`test ${name} ... ok`)
  ) {
    throw new Error(`exact Rust test ${name} did not pass once\n${run.error?.message || text}`);
  }
}

export function check({ writeEvidence = false } = {}) {
  const jar = process.env.TLA2TOOLS || '/tmp/tla2tools.jar';
  const java = process.env.JAVA || 'java';
  if (
    !hasStartupReconcile(
      fs.readFileSync(path.join(root, 'crates/commanderd/src/supervise.rs'), 'utf8')
    )
  )
    throw new Error(
      'source latch failed: run_stdio must directly reconcile and persist before ready'
    );
  if (
    !fs.existsSync(jar) ||
    createHash('sha256').update(fs.readFileSync(jar)).digest('hex') !== TLA_SHA256
  )
    throw new Error('set TLA2TOOLS to the verified tla2tools.jar 1.7.4 (see SKILL.md)');
  const source = reconcileFingerprint(root);
  const meta = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-tlc-'));
  try {
    const configs = [
      ['Reconcile.cfg', null],
      ['ReconcileBroken.cfg', 'NativeCleared'],
      ['ReconcileTaskBroken.cfg', 'TaskFollows'],
      ['ReconcileCleanupBroken.cfg', 'StickyCleanup'],
    ];
    for (const [config, expected] of configs) {
      const dir = path.join(meta, config);
      fs.mkdirSync(dir);
      const run = spawnSync(
        java,
        [
          '-Xmx512m',
          '-jar',
          jar,
          '-workers',
          '1',
          '-metadir',
          dir,
          '-config',
          path.join(skill, config),
          path.join(skill, 'Reconcile.tla'),
        ],
        { cwd: skill, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }
      );
      const text = assertTlcResult(run, expected);
      const counts = text.split('\n').find((line) => line.includes('distinct states found')) || '';
      process.stdout.write(
        `${config}: ${expected ? `expected violation ${expected}` : 'all six invariants hold'}; ${counts.trim()}\n`
      );
    }
    for (const selection of RUST_CHECKS) {
      const cargo = spawnSync(
        'cargo',
        ['test', '--locked', '-p', 'commanderd', ...selection, '--', '--exact', '--test-threads=1'],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 300_000,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '2' },
        }
      );
      const name = selection.at(-1);
      assertRustResult(cargo, name);
      process.stdout.write(`${name}: passed exactly once\n`);
    }
    if (source !== reconcileFingerprint(root))
      throw new Error('reconcile source changed while verification was running');
    if (writeEvidence) {
      const filename = path.join(root, RECONCILE_SKILL);
      const text = fs.readFileSync(filename, 'utf8');
      if (!/`source_sha256: [a-f0-9]{64}`/.test(text))
        throw new Error('skill source_sha256 marker missing');
      fs.writeFileSync(
        filename,
        text.replace(/`source_sha256: [a-f0-9]{64}`/, `\`source_sha256: ${source}\``)
      );
    }
    process.stdout.write(
      `ok: six invariants, three independent negative controls, six exact Rust tests; source_sha256: ${source}\n`
    );
  } finally {
    fs.rmSync(meta, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--write-evidence'))
      throw new Error('usage: check.mjs [--write-evidence]');
    check({ writeEvidence: args.length === 1 });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
