import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BASELINE = 'benchmarks/commanderd-baseline.json';
export const RECONCILE_SKILL = '.cursor/skills/verify-commanderd-reconcile/SKILL.md';
export const RECONCILE_INPUTS = [
  'crates/commanderd/src/runtime.rs',
  'crates/commanderd/src/supervise.rs',
  '.cursor/skills/verify-commanderd-reconcile/Reconcile.tla',
  '.cursor/skills/verify-commanderd-reconcile/Reconcile.cfg',
  '.cursor/skills/verify-commanderd-reconcile/ReconcileBroken.cfg',
  '.cursor/skills/verify-commanderd-reconcile/ReconcileTaskBroken.cfg',
  '.cursor/skills/verify-commanderd-reconcile/ReconcileCleanupBroken.cfg',
  '.cursor/skills/verify-commanderd-reconcile/helpers/check.mjs',
  '.cursor/skills/verify-commanderd-reconcile/helpers/source-latch.mjs',
];
export const SAMPLE_PAIRS = 5;

export function gitOutput(root, args, { binary = false } = {}) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: binary ? undefined : 'utf8',
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr}`);
  }
  return result.stdout;
}

export function isNativeInput(name) {
  return (
    name.startsWith('crates/commanderd/') ||
    name.startsWith('crates/protocol/') ||
    [
      'Cargo.toml',
      'Cargo.lock',
      'rust-toolchain.toml',
      '.cargo/config.toml',
      '.cargo/config',
    ].includes(name)
  );
}

export function isBenchmarkInput(name) {
  return (
    isNativeInput(name) ||
    ['scripts/bench-commanderd.mjs', 'scripts/commanderd-evidence.mjs'].includes(name)
  );
}

export function isReconcileInput(name) {
  return (
    isNativeInput(name) ||
    (name.startsWith('.cursor/skills/verify-commanderd-reconcile/') && name !== RECONCILE_SKILL) ||
    [
      'scripts/commanderd-evidence.mjs',
      'scripts/check-commanderd-staging.mjs',
      'tests/ci/reconcile-verification.test.mjs',
    ].includes(name)
  );
}

export function readSource(root, name, index = false) {
  return index
    ? gitOutput(root, ['show', `:${name}`], { binary: true })
    : fs.readFileSync(path.join(root, name));
}

// Hash each sorted path, byte length, and exact bytes. This binds evidence to
// content rather than a commit SHA that cannot name its own pending commit.
export function fingerprintPaths(root, names, index = false) {
  const hash = createHash('sha256');
  for (const name of [...names].sort()) {
    const bytes = readSource(root, name, index);
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
}

function sourceFingerprint(root, index, includes) {
  const args = ['ls-files', '-z', '--cached'];
  if (!index) args.push('--others', '--exclude-standard');
  const names = [...new Set(gitOutput(root, args).split('\0').filter(Boolean))]
    .filter(includes)
    .filter((name) => index || fs.existsSync(path.join(root, name)));
  if (!names.length) throw new Error('no native verification inputs found');
  return fingerprintPaths(root, names, index);
}

export function benchmarkFingerprint(root, index = false) {
  return sourceFingerprint(root, index, isBenchmarkInput);
}

export function reconcileFingerprint(root, index = false) {
  return sourceFingerprint(root, index, isReconcileInput);
}

export function assertCompleteBaseline(report) {
  if (report.schema_version !== 2 || !Array.isArray(report.errors) || report.errors.length) {
    throw new Error('baseline must be a complete schema 2 report without errors');
  }
  if (
    !/^[a-f0-9]{64}$/.test(report.source?.sha256 || '') ||
    !/^[a-f0-9]{64}$/.test(report.binary?.sha256 || '')
  ) {
    throw new Error('baseline source and binary fingerprints are required');
  }
  if (report.idle?.pairs !== SAMPLE_PAIRS || report.run_bin_true?.pairs !== SAMPLE_PAIRS) {
    throw new Error(`baseline requires ${SAMPLE_PAIRS} complete pairs`);
  }
  const series = [
    report.idle?.commanderd?.rss_kib,
    report.idle?.commanderd?.cpu_pct_one_core,
    report.idle?.node?.rss_kib,
    report.idle?.node?.cpu_pct_one_core,
    report.run_bin_true?.commanderd_ms,
    report.run_bin_true?.node_ms,
    report.limiter_probe?.no_args_ms,
  ];
  if (
    series.some(
      (sample) =>
        !sample ||
        sample.n !== SAMPLE_PAIRS ||
        ![sample.min, sample.median, sample.max].every((n) => Number.isFinite(n) && n >= 0) ||
        sample.min > sample.median ||
        sample.median > sample.max
    )
  ) {
    throw new Error('baseline contains incomplete or invalid measurements');
  }
}
