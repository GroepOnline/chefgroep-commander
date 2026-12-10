import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import timingEvents, {
  SUMMARY_METRIC,
  summaryFromEvents,
  validateSummaryTiming,
} from '../../scripts/ci/test-timing-events.mjs';
import { main, renderMarkdown } from '../../scripts/ci/test-timing-report.mjs';
import { inventoryFromTree, planShards } from '../../scripts/ci/test-shard-plan.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const reporter = path.join(root, 'scripts/ci/test-timing-events.mjs');
const cli = path.join(root, 'scripts/ci/test-timing-report.mjs');
const planner = path.join(root, 'scripts/ci/test-shard-plan.mjs');
const canonical = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test;
const files = ['tests/ci/a.test.mjs', 'tests/ci/b.test.mjs'];
const counts = (tests = 1) => ({
  tests,
  suites: 0,
  passed: tests,
  failed: 0,
  cancelled: 0,
  skipped: 0,
  todo: 0,
  topLevel: tests,
});
const records = () => [
  {
    type: 'header',
    schema_version: 1,
    metric: SUMMARY_METRIC,
    node_version: 'v22.23.2',
    root: '/work/repo',
  },
  ...files.map((file) => ({
    type: 'summary',
    file: `/work/repo/${file}`,
    success: true,
    counts: counts(),
    duration_ms: 250,
  })),
  { type: 'summary', file: null, success: true, counts: counts(2), duration_ms: 400 },
  { type: 'complete' },
];
const encode = (entries) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
const parse = (entries) => summaryFromEvents(encode(entries), files);
const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, DD_TRACE_ENABLED: 'false' });

function temporary(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'native-test-timing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'tests/ci'), { recursive: true });
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      type: 'module',
      scripts: {
        test:
          canonical.slice(0, canonical.indexOf(' tests/golden/')) +
          ' tests/ci/*.test.mjs && npm run check:convergence',
      },
    })
  );
  return dir;
}

function native(dir, selected, destination = path.join(dir, 'events.jsonl')) {
  return spawnSync(
    process.execPath,
    [
      '--test',
      '--test-reporter',
      'spec',
      '--test-reporter-destination',
      'stdout',
      '--test-reporter',
      'junit',
      '--test-reporter-destination',
      path.join(dir, 'junit.xml'),
      '--test-reporter',
      reporter,
      '--test-reporter-destination',
      destination,
      ...selected,
    ],
    { cwd: dir, env: env(), encoding: 'utf8', timeout: 20_000 }
  );
}

test('native stream identifies entryfiles despite helpers, identical titles, nesting and CJS', (t) => {
  const dir = temporary(t);
  writeFileSync(
    path.join(dir, 'helper.mjs'),
    `
    import test from 'node:test';
    import { setTimeout } from 'node:timers/promises';
    test('same title', { concurrency: true }, async (t) => {
      await Promise.all([
        t.test('same title', () => setTimeout(10)),
        t.test('same title', () => setTimeout(10)),
      ]);
    });
  `
  );
  writeFileSync(path.join(dir, files[0]), "import '../../helper.mjs';");
  writeFileSync(
    path.join(dir, files[1]),
    `
    import { createRequire } from 'node:module';
    createRequire(import.meta.url)('../../fixture.cjs');
  `
  );
  writeFileSync(
    path.join(dir, 'fixture.cjs'),
    `
    const test = require('node:test');
    test('same title', () => {});
    test.skip('skipped', () => { throw Error('not executed'); });
    test.todo('todo', () => { throw Error('expected todo'); });
    test.describe('suite', () => { test('nested in suite', () => {}); });
  `
  );
  const result = native(dir, files);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /same title/);
  assert.match(readFileSync(path.join(dir, 'junit.xml'), 'utf8'), /<testsuites/);
  const raw = readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  assert.doesNotMatch(raw, /same title|expected todo|helper\.mjs|fixture\.cjs/);
  const timing = summaryFromEvents(raw, inventoryFromTree(dir));
  assert.equal(timing.schema_version, 2);
  assert.equal(timing.metric, SUMMARY_METRIC);
  assert.equal(timing.node_version, process.version);
  assert.deepEqual(
    timing.by_file.map((row) => row.file),
    files
  );
  const emitted = raw
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((record) => record.type === 'summary' && record.file !== null);
  for (const row of timing.by_file) {
    assert.equal(
      row.seconds,
      emitted.find((record) => record.file === path.join(dir, row.file)).duration_ms / 1000
    );
  }
  assert.equal(timing.by_file[0].counts.tests, 3);
  assert.equal(timing.by_file[1].counts.skipped, 1);
  assert.equal(timing.by_file[1].counts.todo, 1);
  assert.equal(timing.by_file[1].counts.suites, 1);
  const plan = planShards(timing, files, 2);
  assert.equal(plan.schema_version, 2);
  assert.equal(plan.metric, SUMMARY_METRIC);
  assert.ok(plan.shards.every((shard) => 'summed_file_harness_seconds' in shard));
  assert.ok(!('summed_testcase_seconds' in plan));
  assert.match(renderMarkdown(timing), /Native child-harness durations/);
  assert.doesNotMatch(renderMarkdown(timing), /Serial s|Slowest test/);
  const json = path.join(dir, 'timing.json');
  const summary = path.join(dir, 'step-summary.md');
  assert.equal(
    main(['--events', path.join(dir, 'events.jsonl'), '--json', json, '--summary', summary], {
      root: dir,
      log: () => {
        // This fixture intentionally suppresses console output.
      },
    }),
    0
  );
  assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')).by_file, timing.by_file);
});

test('CJS entryfile is reported as itself', (t) => {
  const dir = temporary(t);
  const file = 'fixture.test.cjs';
  writeFileSync(path.join(dir, file), "require('node:test')('cjs', () => {});");
  const result = native(dir, [file]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(
    summaryFromEvents(readFileSync(path.join(dir, 'events.jsonl'), 'utf8'), [file]).by_file[0].file,
    file
  );
});

test('failures, syntax errors, early exits and late asynchronous errors never become usable evidence', (t) => {
  const dir = temporary(t);
  for (const code of [
    "import test from 'node:test'; test('fail', () => { throw Error('expected'); });",
    "import test from 'node:test'; this is invalid syntax !!!",
    'process.exit(0);',
    'process.exit(7);',
    "import test from 'node:test'; test('late', () => { setImmediate(() => { throw Error('late'); }); });",
    "import test from 'node:test'; test('late', () => { setImmediate(() => Promise.reject(Error('late'))); });",
  ]) {
    writeFileSync(path.join(dir, files[0]), code);
    const result = native(dir, [files[0]]);
    assert.notEqual(result.status, null, result.stderr);
    if (code !== 'process.exit(0);')
      assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.throws(() =>
      summaryFromEvents(readFileSync(path.join(dir, 'events.jsonl'), 'utf8'), [files[0]])
    );
  }
});

test('unwritable reporter destination remains a nonzero CLI error', (t) => {
  const dir = temporary(t);
  writeFileSync(path.join(dir, files[0]), "import test from 'node:test'; test('ok', () => {});");
  const result = native(dir, [files[0]], dir);
  assert.notEqual(result.status, 0);
  assert.notEqual(result.status, null, result.stderr);
  assert.match(result.stderr, /EISDIR/);
});

test('reporter emits no complete marker after a source stream error', async () => {
  const output = [];
  async function* broken() {
    yield { type: 'test:stdout', data: { message: 'must not persist' } };
    throw Error('stream broke');
  }
  await assert.rejects(async () => {
    for await (const chunk of timingEvents(broken())) output.push(chunk);
  }, /stream broke/);
  assert.equal(output.length, 1);
  assert.deepEqual(
    output.map((chunk) => JSON.parse(chunk).type),
    ['header']
  );
  assert.doesNotMatch(output.join(''), /must not persist/);
});

test('native summary format fails closed on incomplete, duplicate and malformed evidence', () => {
  const timing = parse(records());
  assert.equal(timing.by_file[0].seconds, 0.25);
  assert.doesNotThrow(() => validateSummaryTiming(timing));
  assert.throws(() => summaryFromEvents(encode(records()).slice(0, -1), files), /truncated/);
  assert.throws(() => summaryFromEvents(encode(records()) + '\n', files));
  for (const mutate of [
    (r) => r.shift(),
    (r) => r.pop(),
    (r) => r.splice(3, 1),
    (r) => r.splice(1, 1),
    (r) => r.splice(1, 0, r[1]),
    (r) => r.splice(4, 0, r[3]),
    (r) => r.splice(4, 0, { type: 'complete' }),
    (r) => {
      r[0].metric = 'testcase-sums';
    },
    (r) => {
      r[0].node_version = '';
    },
    (r) => {
      r[0].root = '/work/repo/../repo';
    },
    (r) => {
      r[1].success = false;
    },
    (r) => {
      r[3].success = false;
    },
    (r) => {
      r[1].counts.failed = 1;
    },
    (r) => {
      r[3].counts.cancelled = 1;
    },
    (r) => {
      r[3].counts.tests = 3;
    },
    (r) => {
      r[1].counts.tests = Number.MAX_SAFE_INTEGER + 1;
    },
    (r) => {
      r[1].duration_ms = null;
    },
    (r) => {
      r[1].duration_ms = '1';
    },
    (r) => {
      r[1].duration_ms = -1;
    },
  ]) {
    const r = records();
    mutate(r);
    assert.throws(() => parse(r));
  }
  for (const file of [
    '',
    'tests/ci/a.test.mjs',
    '/elsewhere/a.test.mjs',
    '/work/repo/tests/ci/../ci/a.test.mjs',
    '/work/repo/tests/ci/unknown.test.mjs',
    '/work/repo/tests/ci/a\\bad.test.mjs',
    '/work/repo/tests/ci/a\nbad.test.mjs',
  ]) {
    const r = records();
    r[1].file = file;
    assert.throws(() => parse(r));
  }
  for (const duration_ms of [NaN, Infinity, -Infinity]) {
    const bad = structuredClone(timing);
    bad.by_file[0].duration_ms = duration_ms;
    assert.throws(() => validateSummaryTiming(bad));
  }
  const inconsistent = structuredClone(timing);
  inconsistent.by_file[0].seconds += 1;
  assert.throws(() => validateSummaryTiming(inconsistent), /seconds/);
  const overflowCounts = records();
  for (const record of overflowCounts.slice(1, 3)) record.counts.passed = Number.MAX_SAFE_INTEGER;
  assert.throws(() => parse(overflowCounts), /overflow/);
  for (const field of ['complete', 'metric', 'global_summary']) {
    const bad = structuredClone(timing);
    delete bad[field];
    assert.throws(() => planShards(bad, files, 1));
  }
  const zero = records();
  zero[1].duration_ms = 0;
  assert.equal(parse(zero).by_file[0].seconds, 0);
  const large = structuredClone(timing);
  for (const row of large.by_file) {
    row.duration_ms = Number.MAX_VALUE;
    row.seconds = row.duration_ms / 1000;
  }
  large.by_file[0].seconds = Infinity;
  assert.throws(() => validateSummaryTiming(large));
});

test('schema-2 planner CLI reconciles the current inventory without changing the legacy metric', (t) => {
  const dir = temporary(t);
  const inventory = inventoryFromTree();
  const timing = {
    schema_version: 2,
    metric: SUMMARY_METRIC,
    complete: true,
    node_version: process.version,
    global_summary: { file: null, success: true, counts: counts(inventory.length), duration_ms: 1 },
    tests: inventory.length,
    files: inventory.length,
    by_file: inventory.map((file) => ({
      file,
      success: true,
      counts: counts(),
      duration_ms: 0,
      seconds: 0,
    })),
  };
  const input = path.join(dir, 'native.json');
  const output = path.join(dir, 'plan.json');
  writeFileSync(input, JSON.stringify(timing));
  const result = spawnSync(
    process.execPath,
    [planner, '--input', input, '--shards', '2', '--output', output],
    { cwd: dir, env: env(), encoding: 'utf8', timeout: 10_000 }
  );
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(plan.file_count, inventory.length);
  assert.equal(plan.summed_file_harness_seconds, 0);
  assert.equal(plan.metric, SUMMARY_METRIC);
  for (const file of [null, '', undefined]) {
    assert.throws(
      () =>
        planShards(
          {
            schema_version: 1,
            by_file: [{ file, seconds: 0 }],
          },
          inventory,
          1
        ),
      /no file identity/
    );
  }
});

test('postprocessor rejects corrupt events without fallback or touching outputs; refuses aliases', (t) => {
  const dir = temporary(t);
  const input = path.join(dir, 'events.jsonl');
  const output = path.join(dir, 'timing.json');
  const summary = path.join(dir, 'summary.md');
  const junit = path.join(dir, 'junit.xml');
  writeFileSync(junit, '<testsuites><testcase name="ok" time="1"/></testsuites>');
  writeFileSync(input, encode(records()));
  writeFileSync(output, 'preserve output');
  writeFileSync(summary, 'preserve summary');
  const result = spawnSync(
    process.execPath,
    [cli, junit, '--events', input, '--json', output, '--summary', summary],
    { cwd: root, env: env(), encoding: 'utf8', timeout: 10_000 }
  );
  assert.equal(result.status, 2);
  assert.equal(readFileSync(output, 'utf8'), 'preserve output');
  assert.equal(readFileSync(summary, 'utf8'), 'preserve summary');
  assert.throws(() =>
    main(['--events', path.join(dir, 'missing'), '--json', output], {
      root: dir,
      log: () => {
        // This fixture intentionally suppresses console output.
      },
    })
  );
  symlinkSync(input, path.join(dir, 'symlink'));
  linkSync(input, path.join(dir, 'hardlink'));
  for (const alias of [input, path.join(dir, 'symlink'), path.join(dir, 'hardlink')]) {
    assert.throws(() => main(['--events', input, '--json', alias], { root: dir }), /collision/);
  }
  assert.throws(
    () => main(['--events', input, '--json', output, '--summary', output], { root: dir }),
    /collision/
  );
  assert.throws(() => main([junit, '--json', junit], { root: dir }), /collision/);
  const badPlan = spawnSync(
    process.execPath,
    [planner, '--input', output, '--shards', '1', '--output', summary],
    { cwd: dir, env: env(), encoding: 'utf8', timeout: 10_000 }
  );
  assert.equal(badPlan.status, 2);
  assert.equal(readFileSync(summary, 'utf8'), 'preserve summary');
});
