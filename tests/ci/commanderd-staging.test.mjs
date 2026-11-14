import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  BASELINE,
  RECONCILE_INPUTS,
  RECONCILE_SKILL,
  benchmarkFingerprint,
  reconcileFingerprint,
} from '../../scripts/commanderd-evidence.mjs';

const localVars = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .trim()
  .split('\n');
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !localVars.includes(key))
);
const run = (dir, args) =>
  execFileSync('git', args, {
    cwd: dir,
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10_000,
  });
const put = (dir, name, text) => {
  const target = path.join(dir, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
};
const sample = () => ({ n: 5, min: 1, median: 2, max: 3 });

function evidence(dir, { skill = true } = {}) {
  const report = {
    schema_version: 2,
    errors: [],
    source: { sha256: benchmarkFingerprint(dir) },
    binary: { sha256: 'b'.repeat(64) },
    idle: {
      pairs: 5,
      commanderd: { rss_kib: sample(), cpu_pct_one_core: sample() },
      node: { rss_kib: sample(), cpu_pct_one_core: sample() },
    },
    run_bin_true: { pairs: 5, commanderd_ms: sample(), node_ms: sample() },
    limiter_probe: { no_args_ms: sample() },
  };
  put(dir, BASELINE, JSON.stringify(report));
  if (skill)
    put(
      dir,
      RECONCILE_SKILL,
      `Test fixture evidence\n\`source_sha256: ${reconcileFingerprint(dir)}\`\n`
    );
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-index-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  run(dir, ['init', '-q']);
  run(dir, ['config', 'user.name', 'Index Test']);
  run(dir, ['config', 'user.email', 'index-test@example.invalid']);
  run(dir, ['config', 'commit.gpgsign', 'false']);
  run(dir, ['config', 'core.hooksPath', '.git/hooks']);
  // Detached auto maintenance outlives `git commit` and races the recursive cleanup.
  run(dir, ['config', 'maintenance.auto', 'false']);
  for (const name of ['scripts/check-commanderd-staging.mjs', 'scripts/commanderd-evidence.mjs'])
    put(dir, name, fs.readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'));
  for (const name of RECONCILE_INPUTS) put(dir, name, '// fixture source\n');
  put(dir, 'docs.md', 'base\n');
  run(dir, ['add', '.']);
  evidence(dir);
  run(dir, ['add', '.']);
  run(dir, ['commit', '-qm', 'fixture bootstrap']);
  const hook = path.join(dir, '.git/hooks/pre-commit');
  fs.writeFileSync(
    hook,
    `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' scripts/check-commanderd-staging.mjs\n`,
    { mode: 0o700 }
  );
  return dir;
}

const changeNative = (dir) =>
  fs.appendFileSync(
    path.join(dir, RECONCILE_INPUTS[0]),
    '// changed body without the function-name marker\n'
  );
const commit = (dir, args) =>
  spawnSync('git', args, { cwd: dir, env: gitEnv, encoding: 'utf8', timeout: 10_000 });
const denied = (result) => {
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /commanderd staging contract failed closed/);
};

test('normal pre-commit sees the actual index for commit flags and pathspecs', async (t) => {
  const cases = [
    ['staged', ['commit', '-m', 'staged'], true],
    ['all', ['commit', '-am', 'all'], false],
    ['git options', ['-c', 'color.ui=false', '--no-pager', 'commit', '-am', 'options'], false],
    ['only', ['commit', '--only', '-m', 'message -- is text', '--', 'crates/commanderd'], false],
    ['include', ['commit', '--include', '-m', 'include', '--', 'crates/commanderd'], false],
    ['dot', ['commit', '-m', 'dot', '--', '.'], false],
    ['glob', ['commit', '-m', 'glob', '--', 'crates/*'], false],
  ];
  for (const [name, args, stage] of cases)
    await t.test(name, (sub) => {
      const dir = fixture(sub);
      changeNative(dir);
      if (stage) run(dir, ['add', RECONCILE_INPUTS[0]]);
      denied(commit(dir, args));
    });
});

test('shell wrappers and add/commit chains cannot observe a stale index', async (t) => {
  for (const command of [
    'git add crates && git commit -m chained',
    'git add crates\nenv git commit -m newline',
    '(git add crates && git commit -m subshell)',
  ])
    await t.test(command, (sub) => {
      const dir = fixture(sub);
      changeNative(dir);
      denied(
        spawnSync('/bin/sh', ['-c', command], {
          cwd: dir,
          env: gitEnv,
          encoding: 'utf8',
          timeout: 10_000,
        })
      );
    });
});

test('NUL-delimited paths include unusual native filenames', (t) => {
  const dir = fixture(t);
  put(dir, 'crates/commanderd/src/naïve\nname.rs', '// new source\n');
  run(dir, ['add', 'crates']);
  denied(commit(dir, ['commit', '-m', 'unusual path']));
});

test('renaming a native source outside the crate still requires new evidence', (t) => {
  const dir = fixture(t);
  run(dir, ['mv', RECONCILE_INPUTS[0], 'moved-runtime.rs']);
  const result = commit(dir, ['commit', '-m', 'rename source']);
  denied(result);
  assert.match(result.stderr, /baseline does not describe this commit index/);
});

test('a fresh baseline alone does not excuse stale reconcile evidence', (t) => {
  const dir = fixture(t);
  changeNative(dir);
  evidence(dir, { skill: false });
  run(dir, ['add', '.']);
  const result = commit(dir, ['commit', '-m', 'stale reconcile']);
  denied(result);
  assert.match(result.stderr, /reconcile verification is stale/);
});

test('reconcile evidence binds imported helpers, build inputs and every native entry point', async (t) => {
  for (const name of [
    'scripts/commanderd-evidence.mjs',
    'scripts/check-commanderd-staging.mjs',
    'Cargo.toml',
    '.cargo/config.toml',
    'crates/commanderd/src/main.rs',
    'crates/commanderd/src/process.rs',
    'crates/commanderd/tests/startup_quarantine.rs',
  ]) {
    await t.test(name, (sub) => {
      const dir = fixture(sub);
      const previous = fs.existsSync(path.join(dir, name))
        ? fs.readFileSync(path.join(dir, name), 'utf8')
        : '';
      put(dir, name, `${previous}\n// changed verification input\n`);
      evidence(dir, { skill: false });
      run(dir, ['add', '.']);
      const result = commit(dir, ['commit', '-m', 'stale imported verification input']);
      denied(result);
      assert.match(result.stderr, /reconcile verification is stale/);
    });
  }
});

test('native commit succeeds only with complete evidence for the same index', (t) => {
  const dir = fixture(t);
  changeNative(dir);
  evidence(dir);
  run(dir, ['add', '.']);
  const result = commit(dir, ['commit', '-m', 'verified fixture']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run(dir, ['status', '--porcelain']).trim(), '');
});

test('successful fixture commits leave no detached git maintenance writer', async (t) => {
  const REPEATS = 5;
  for (let i = 0; i < REPEATS; i++)
    await t.test(`iteration ${i + 1}`, (sub) => {
      const dir = fixture(sub);
      const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-index-trace-'));
      sub.after(() => fs.rmSync(traceDir, { recursive: true, force: true }));
      const traceFile = path.join(traceDir, 'trace.json');
      changeNative(dir);
      evidence(dir);
      run(dir, ['add', '.']);
      const result = spawnSync('git', ['commit', '-m', 'verified fixture'], {
        cwd: dir,
        env: { ...gitEnv, GIT_TRACE2_EVENT: traceFile },
        encoding: 'utf8',
        timeout: 10_000,
      });
      assert.equal(result.status, 0, result.stderr);
      const children = fs
        .readFileSync(traceFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((event) => event.event === 'child_start');
      assert.ok(
        children.some((event) => event.child_class === 'hook'),
        'trace did not record the pre-commit hook child'
      );
      assert.ok(
        !children.some((event) => (event.argv ?? []).includes('maintenance')),
        'git maintenance child started'
      );
      assert.ok(
        !children.some(
          (event) => (event.argv ?? []).includes('gc') && (event.argv ?? []).includes('--auto')
        ),
        'git gc --auto child started'
      );
      fs.rmSync(dir, { recursive: true });
      assert.equal(fs.existsSync(dir), false);
    });
});

test('working-tree evidence cannot attest a partially staged native source', (t) => {
  const dir = fixture(t);
  changeNative(dir);
  run(dir, ['add', 'crates']);
  changeNative(dir);
  evidence(dir);
  run(dir, ['add', BASELINE, RECONCILE_SKILL]);
  const result = commit(dir, ['commit', '-m', 'partial']);
  denied(result);
  assert.match(result.stderr, /baseline does not describe this commit index/);
});

test('partial benchmark results fail even with a matching source fingerprint', (t) => {
  const dir = fixture(t);
  changeNative(dir);
  evidence(dir);
  const report = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), 'utf8'));
  report.run_bin_true.commanderd_ms.n = 4;
  put(dir, BASELINE, JSON.stringify(report));
  run(dir, ['add', '.']);
  const result = commit(dir, ['commit', '-m', 'incomplete report']);
  denied(result);
  assert.match(result.stderr, /incomplete/);
});

test('documentation mentions do not trigger native rules and --only respects its temporary index', (t) => {
  const dir = fixture(t);
  changeNative(dir);
  run(dir, ['add', 'crates']);
  put(dir, 'docs.md', 'Document reconcile_native_orphans without changing code.\n');
  const result = commit(dir, ['commit', '--only', '-m', 'documentation', '--', 'docs.md']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run(dir, ['diff', '--cached', '--name-only']).trim(), RECONCILE_INPUTS[0]);
});
