import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  main,
  overBudget,
  parseArgs,
  parseJunit,
  renderMarkdown,
  summarize,
} from '../../scripts/ci/test-timing-report.mjs';

const script = fileURLToPath(new URL('../../scripts/ci/test-timing-report.mjs', import.meta.url));
const root = '/work/repo';
const xml = (cases) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${cases.join('\n')}\n\t<!-- tests ${cases.length} -->\n</testsuites>\n`;
const fixture = xml([
  '\t<testcase name="fast" time="0.250000" classname="test" file="/work/repo/tests/a/one.test.mjs"/>',
  '\t<testcase name="slow &amp; &quot;quoted&quot; a &gt; b" time="12.500000" classname="test" file="/work/repo/tests/a/one.test.mjs"/>',
  '\t<testsuite name="suite" time="40" tests="2">',
  '\t\t<testcase name="nested" time="30.000000" classname="test" file="/work/repo/tests/b/two.test.mjs">',
  '\t\t\t<failure type="testCodeFailure" message="boom"/>',
  '\t\t</testcase>',
  '\t\t<testcase name="sibling" time="1.000000" classname="test" file="/work/repo/tests/b/two.test.mjs"/>',
  '\t</testsuite>',
]);

test('parseJunit reads leaf testcases, decodes entities and ignores suite totals', () => {
  const cases = parseJunit(fixture);
  assert.equal(cases.length, 4);
  assert.equal(cases[1].name, 'slow & "quoted" a > b');
  assert.equal(cases[2].seconds, 30);
  assert.equal(cases[2].file, '/work/repo/tests/b/two.test.mjs');
});

test('parseJunit keeps a test name containing a literal > inside the attribute', () => {
  const cases = parseJunit(
    xml(['<testcase name="a > b" time="1" file="/work/repo/tests/x.test.mjs"/>'])
  );
  assert.deepEqual(cases, [{ name: 'a > b', file: '/work/repo/tests/x.test.mjs', seconds: 1 }]);
});

test('parseJunit rejects reports that are not node:test JUnit or lack a valid time', () => {
  assert.throws(() => parseJunit('<html></html>'), /missing <testsuites>/);
  assert.throws(() => parseJunit(xml(['<testcase name="x" file="/f"/>'])), /invalid testcase time/);
  assert.throws(() => parseJunit(xml(['<testcase name="x" time="-1"/>'])), /invalid testcase time/);
});

test('summarize sums serial time per file, sorts slowest first and records the slowest test', () => {
  const summary = summarize(parseJunit(fixture), { root });
  assert.equal(summary.tests, 4);
  assert.equal(summary.files, 2);
  assert.equal(summary.serial_seconds, 43.8);
  assert.deepEqual(
    summary.by_file.map((entry) => [entry.file, entry.tests, entry.seconds]),
    [
      ['tests/b/two.test.mjs', 2, 31],
      ['tests/a/one.test.mjs', 2, 12.8],
    ]
  );
  assert.deepEqual(summary.by_file[0].slowest, { name: 'nested', seconds: 30 });
});

test('timing numbers reject blank, nonfinite and overflowing evidence but keep zero', () => {
  for (const time of ['', ' ', 'NaN', 'Infinity', '-Infinity', '1e309']) {
    assert.throws(
      () => parseJunit(xml([`<testcase name="x" time="${time}"/>`])),
      /invalid testcase time/
    );
  }
  assert.equal(parseJunit(xml(['<testcase name="x" time="0"/>']))[0].seconds, 0);
  for (const seconds of [NaN, Infinity, -1, '1']) {
    assert.throws(
      () => summarize([{ name: 'x', file: '/f', seconds }]),
      /invalid testcase seconds/
    );
  }
  assert.throws(
    () => summarize([{ name: 'x', file: '/f', seconds: 1e308 }]),
    /outside the supported finite range/
  );
  assert.throws(
    () => summarize(Array.from({ length: 20 }, () => ({ name: 'x', file: '/f', seconds: 1e307 }))),
    /outside the supported finite range/
  );
  for (const budget of ['Infinity', '-Infinity', '1e309']) {
    assert.throws(
      () => parseArgs(['a.xml', '--file-budget-seconds', budget]),
      /--file-budget-seconds/
    );
  }
});

test('equal file timings use locale-independent ordering regardless of input order', () => {
  const cases = ['a', 'Z', 'A'].map((name) => ({
    name,
    file: `${root}/tests/${name}.test.mjs`,
    seconds: 1,
  }));
  const expected = ['tests/A.test.mjs', 'tests/Z.test.mjs', 'tests/a.test.mjs'];
  assert.deepEqual(
    summarize(cases, { root }).by_file.map((entry) => entry.file),
    expected
  );
  assert.deepEqual(
    summarize([...cases].reverse(), { root }).by_file.map((entry) => entry.file),
    expected
  );
});

test('summarize keeps paths outside the root absolute and never fabricates a missing file path', () => {
  const summary = summarize(
    [
      { name: 'a', file: '/elsewhere/x.test.mjs', seconds: 1 },
      { name: 'b', file: null, seconds: 2 },
    ],
    { root }
  );
  // A fabricated filename would read as complete evidence; null keeps the gap visible.
  assert.deepEqual(
    summary.by_file.map((entry) => entry.file),
    [null, '/elsewhere/x.test.mjs']
  );
  const tied = summarize(
    [
      { name: 'b', file: null, seconds: 1 },
      { name: 'a', file: '/elsewhere/x.test.mjs', seconds: 1 },
    ],
    { root }
  );
  assert.deepEqual(
    tied.by_file.map((entry) => entry.file),
    ['/elsewhere/x.test.mjs', null]
  );
  const markdown = renderMarkdown(summary, { title: 'timing' });
  assert.match(markdown, /\(no file identity\)/);
  assert.doesNotMatch(markdown, /unknown file/);
});

test('overBudget flags only files above a positive budget', () => {
  const summary = summarize(parseJunit(fixture), { root });
  assert.deepEqual(
    overBudget(summary, 20).map((entry) => entry.file),
    ['tests/b/two.test.mjs']
  );
  assert.deepEqual(overBudget(summary, undefined), []);
  assert.deepEqual(overBudget(summary, 0), []);
});

test('renderMarkdown escapes table cells and states the budget outcome', () => {
  const summary = summarize(
    [{ name: 'pipe | name', file: '/work/repo/tests/x.test.mjs', seconds: 5 }],
    { root }
  );
  const within = renderMarkdown(summary, { budgetSeconds: 10 });
  assert.match(within, /Every file is within the 10s per-file budget/);
  assert.match(within, /pipe \\\| name/);
  assert.match(renderMarkdown(summary, { budgetSeconds: 1 }), /1 file\(s\) exceed the 1s/);
  assert.doesNotMatch(renderMarkdown(summary), /budget/);
});

test('parseArgs validates options', () => {
  assert.deepEqual(parseArgs(['a.xml', '--top', '3', '--file-budget-seconds', '150']), {
    inputs: ['a.xml'],
    top: 3,
    budgetSeconds: 150,
    summary: null,
    json: null,
    title: undefined,
  });
  assert.throws(() => parseArgs([]), /at least one JUnit report/);
  assert.throws(() => parseArgs(['a.xml', '--top', '0']), /--top/);
  assert.throws(() => parseArgs(['a.xml', '--file-budget-seconds', 'x']), /--file-budget-seconds/);
  assert.throws(() => parseArgs(['a.xml', '--bogus']), /unknown option/);
  assert.throws(() => parseArgs(['a.xml', '--json']), /requires a value/);
});

test('main writes the step summary, JSON and budget warnings, and tolerates a missing report', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'timing-report-'));
  try {
    const report = path.join(dir, 'junit.xml');
    const summaryFile = path.join(dir, 'summary.md');
    const jsonFile = path.join(dir, 'timing.json');
    writeFileSync(report, fixture);
    writeFileSync(summaryFile, 'existing\n');
    const logs = [];
    const status = main(
      [
        report,
        path.join(dir, 'absent.xml'),
        '--file-budget-seconds',
        '20',
        '--summary',
        summaryFile,
        '--json',
        jsonFile,
      ],
      { root, log: (line) => logs.push(line) }
    );
    assert.equal(status, 0);
    assert.ok(logs.some((line) => line.startsWith('::notice title=Test timing::no JUnit report')));
    assert.ok(
      logs.includes(
        '::warning title=Test file over budget::tests/b/two.test.mjs took 31s serially (budget 20s)'
      )
    );
    assert.match(readFileSync(summaryFile, 'utf8'), /^existing\n### Node test timing/);
    const json = JSON.parse(readFileSync(jsonFile, 'utf8'));
    assert.equal(json.schema_version, 1);
    assert.equal(json.budget_seconds, 20);
    assert.equal(json.by_file[0].file, 'tests/b/two.test.mjs');

    const none = [];
    assert.equal(main([path.join(dir, 'absent.xml')], { root, log: (line) => none.push(line) }), 0);
    assert.equal(none.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits 2 on a malformed report instead of hiding a broken reporter', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'timing-report-'));
  try {
    const report = path.join(dir, 'junit.xml');
    writeFileSync(report, '<nope/>');
    const result = spawnSync(process.execPath, [script, report], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /missing <testsuites>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical reporter defaults to a regular file and preserves custom paths and failures', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'timing-report-default-'));
  try {
    const packageFile = new URL('../../package.json', import.meta.url);
    const command = JSON.parse(readFileSync(packageFile, 'utf8')).scripts.test;
    const prefix = command
      .split(' tests/golden/')[0]
      .replace(
        './scripts/ci/test-timing-events.mjs',
        fileURLToPath(new URL('../../scripts/ci/test-timing-events.mjs', import.meta.url))
      );
    assert.notEqual(prefix, command, 'exercise the canonical reporter command prefix');
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: `${prefix} fixture.test.mjs` } })
    );
    const fixtureFile = path.join(dir, 'fixture.test.mjs');
    const env = { ...process.env };
    // This is a fresh npm invocation, not a child in the parent's test protocol.
    delete env.NODE_TEST_CONTEXT;
    delete env.COMMANDER_TEST_JUNIT;
    delete env.COMMANDER_TEST_SHARD;
    for (const destination of [undefined, '', path.join(dir, 'custom report.xml')]) {
      if (destination === undefined) delete env.COMMANDER_TEST_JUNIT;
      else env.COMMANDER_TEST_JUNIT = destination;
      writeFileSync(fixtureFile, "import test from 'node:test'; test('fixture passes', () => {});");
      const result = spawnSync('npm', ['test', '--prefix', dir], {
        env,
        encoding: 'utf8',
        timeout: 20_000,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /fixture passes/);
      const report = readFileSync(destination || path.join(dir, 'node-tests-junit.xml'), 'utf8');
      assert.match(report, /<testsuites\b/);
      assert.match(report, /name="fixture passes"/);
      const events = readFileSync(
        `${destination || path.join(dir, 'node-tests-junit.xml')}.events.jsonl`,
        'utf8'
      );
      assert.match(events, /"type":"complete"/);
      assert.match(events, /"type":"summary"/);
    }
    delete env.COMMANDER_TEST_JUNIT;
    env.COMMANDER_TEST_SHARD = '2/3';
    writeFileSync(fixtureFile, "import test from 'node:test'; test('fixture passes', () => {});");
    rmSync(path.join(dir, 'node-tests-junit.xml'), { force: true });
    rmSync(path.join(dir, 'node-tests-junit.xml.events.jsonl'), { force: true });
    const sharded = spawnSync('npm', ['test', '--prefix', dir], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(sharded.status, 0, sharded.stderr);
    const shardReport = path.join(dir, 'node-tests-junit-shard-2-3.xml');
    assert.equal(existsSync(shardReport), true);
    assert.equal(existsSync(`${shardReport}.events.jsonl`), true);
    assert.equal(existsSync(path.join(dir, 'node-tests-junit.xml')), false);
    delete env.COMMANDER_TEST_SHARD;
    writeFileSync(
      fixtureFile,
      "import test from 'node:test'; test('fixture fails', () => { throw new Error('expected'); });"
    );
    const failed = spawnSync('npm', ['test', '--prefix', dir], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(failed.status, 1);
    assert.match(readFileSync(path.join(dir, 'node-tests-junit.xml'), 'utf8'), /<failure\b/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
