import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVALUATOR = path.join(ROOT, '.auto/evaluate-json.mjs');
const BENCH = path.join(ROOT, '.auto/bench.mjs');
const METRICS = [
  'METRIC search_ms=12.5',
  'METRIC hits=200',
  'METRIC files_visited=1600',
  'METRIC dirs_visited=41',
  'METRIC min_ms=11.2',
  'METRIC p95_ms=14.8',
  'METRIC inner_runs=9',
  'METRIC corpus_files=1600',
  'METRIC corpus_lines=128000',
  'METRIC corpus_bytes=7259400',
].join('\n');

function withoutMetric(name) {
  return METRICS.split('\n')
    .filter((line) => !line.startsWith(`METRIC ${name}=`))
    .join('\n');
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autoresearch-evaluator-'));
  const auto = path.join(root, '.auto');
  await fs.mkdir(auto);
  await fs.copyFile(EVALUATOR, path.join(auto, 'evaluate-json.mjs'));
  const checks = path.join(auto, 'checks.sh');
  const measure = path.join(auto, 'measure.sh');
  return { root, checks, measure };
}

async function writeScript(file, body) {
  await fs.writeFile(file, `#!/usr/bin/env bash\n${body}\n`);
}

function evaluate(f, env = {}) {
  return spawnSync(process.execPath, [path.join(f.root, '.auto/evaluate-json.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('autoresearch evaluator accepts a complete passing result', async (t) => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await writeScript(f.checks, 'exit 0');
  await writeScript(f.measure, `printf '%s\\n' '${METRICS}'`);
  const result = evaluate(f);
  assert.equal(
    result.status,
    0,
    `status=${result.status} error=${result.error} signal=${result.signal} stdout=${result.stdout} stderr=${result.stderr}`
  );
  assert.deepEqual(JSON.parse(result.stdout), {
    search_ms: 12.5,
    hits: 200,
    files_visited: 1600,
    dirs_visited: 41,
    min_ms: 11.2,
    p95_ms: 14.8,
    inner_runs: 9,
    corpus_files: 1600,
    corpus_lines: 128000,
    corpus_bytes: 7259400,
    checks_passed: 1,
  });
});

test('evaluator ignores metric-looking stderr diagnostics', async (t) => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await writeScript(f.checks, 'exit 0');
  await writeScript(f.measure, `printf '%s\\n' '${METRICS}'\nprintf 'METRIC hits=3\\n' >&2`);
  const result = evaluate(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hits, 200);
});

test('autoresearch evaluator fails closed when checks or measurement fail', async (t) => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await writeScript(f.checks, 'echo rejected >&2; exit 7');
  await writeScript(f.measure, `printf '%s\\n' '${METRICS}'`);
  let result = evaluate(f);
  assert.notEqual(result.status, 0);
  assert.equal(JSON.parse(result.stdout).checks_passed, 0);
  assert.match(JSON.parse(result.stdout).error, /checks failed.*status 7/);
  assert.match(result.stderr, /rejected/);

  await writeScript(f.checks, 'exit 0');
  await writeScript(f.measure, 'exit 9');
  result = evaluate(f);
  assert.notEqual(result.status, 0);
  assert.match(JSON.parse(result.stdout).error, /measurement failed.*status 9/);

  await writeScript(f.measure, 'kill -TERM $$');
  result = evaluate(f);
  assert.notEqual(result.status, 0);
  assert.match(JSON.parse(result.stdout).error, /measurement failed.*terminated by SIGTERM/);
});

test('autoresearch evaluator rejects missing and non-finite metrics', async (t) => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await writeScript(f.checks, 'exit 0');
  for (const [name, output, expected] of [
    ['missing', "printf '%s\\n' 'METRIC search_ms=12.5'", /missing metrics/],
    [
      'non-finite',
      `printf '%s\\n' '${METRICS.replace('search_ms=12.5', 'search_ms=NaN')}'`,
      /invalid metrics.*search_ms/,
    ],
    ['empty', 'true', /missing metrics/],
    ['missing hits', `printf '%s\\n' '${withoutMetric('hits')}'`, /missing metrics: hits/],
    [
      'missing corpus size',
      `printf '%s\\n' '${withoutMetric('corpus_files')}'`,
      /missing metrics: corpus_files/,
    ],
    [
      'missing run count',
      `printf '%s\\n' '${withoutMetric('inner_runs')}'`,
      /missing metrics: inner_runs/,
    ],
    [
      'missing corpus lines',
      `printf '%s\\n' '${withoutMetric('corpus_lines')}'`,
      /missing metrics: corpus_lines/,
    ],
    [
      'missing corpus bytes',
      `printf '%s\\n' '${withoutMetric('corpus_bytes')}'`,
      /missing metrics: corpus_bytes/,
    ],
    [
      'zero search time',
      `printf '%s\\n' '${METRICS.replace('search_ms=12.5', 'search_ms=0')}'`,
      /metrics must be positive: search_ms/,
    ],
    [
      'negative count',
      `printf '%s\\n' '${METRICS.replace('files_visited=1600', 'files_visited=-1')}'`,
      /invalid metrics.*files_visited/,
    ],
    [
      'duplicate metric',
      `printf '%s\\n' '${METRICS}'\nprintf 'METRIC hits=81\\n'`,
      /duplicate metrics: hits/,
    ],
    [
      'wrong hits',
      `printf '%s\\n' '${METRICS.replace('hits=200', 'hits=199')}'`,
      /workload drift: hits expected 200 got 199/,
    ],
    [
      'wrong corpus size',
      `printf '%s\\n' '${METRICS.replace('corpus_files=1600', 'corpus_files=1599')}'`,
      /workload drift: corpus_files expected 1600 got 1599/,
    ],
    [
      'wrong run count',
      `printf '%s\\n' '${METRICS.replace('inner_runs=9', 'inner_runs=8')}'`,
      /workload drift: inner_runs expected 9 got 8/,
    ],
    [
      'wrong files visited',
      `printf '%s\\n' '${METRICS.replace('files_visited=1600', 'files_visited=1599')}'`,
      /workload drift: files_visited expected 1600 got 1599/,
    ],
    [
      'wrong directories visited',
      `printf '%s\\n' '${METRICS.replace('dirs_visited=41', 'dirs_visited=40')}'`,
      /workload drift: dirs_visited expected 41 got 40/,
    ],
    [
      'wrong corpus lines',
      `printf '%s\\n' '${METRICS.replace('corpus_lines=128000', 'corpus_lines=126400')}'`,
      /workload drift: corpus_lines expected 128000 got 126400/,
    ],
    [
      'wrong corpus bytes',
      `printf '%s\\n' '${METRICS.replace('corpus_bytes=7259400', 'corpus_bytes=7200000')}'`,
      /workload drift: corpus_bytes expected 7259400 got 7200000/,
    ],
    [
      'zero visited directories',
      `printf '%s\\n' '${METRICS.replace('dirs_visited=41', 'dirs_visited=0')}'`,
      /metrics must be positive: dirs_visited/,
    ],
  ]) {
    await t.test(name, async () => {
      await writeScript(f.measure, output);
      const result = evaluate(f);
      assert.notEqual(result.status, 0);
      assert.match(JSON.parse(result.stdout).error, expected);
    });
  }
});

test('autoresearch evaluator fails closed when bash is unavailable', async (t) => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const result = evaluate(f, { PATH: '' });
  assert.notEqual(result.status, 0);
  assert.match(JSON.parse(result.stdout).error, /checks failed: spawnSync bash/);
});

function runBench(tmpdir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BENCH], {
      cwd: ROOT,
      env: { ...process.env, TMPDIR: tmpdir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('parallel benchmark invocations use and remove isolated corpora', async (t) => {
  const tmpdir = await fs.mkdtemp(path.join(os.tmpdir(), 'autoresearch-parallel-'));
  t.after(() => fs.rm(tmpdir, { recursive: true, force: true }));
  const [first, second] = await Promise.all([runBench(tmpdir), runBench(tmpdir)]);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  assert.match(first.stdout, /METRIC hits=200/, `code=${first.code} stderr=${first.stderr}`);
  assert.match(second.stdout, /METRIC hits=200/, `code=${second.code} stderr=${second.stderr}`);
  assert.deepEqual(await fs.readdir(tmpdir), []);
});

async function createBenchFixture(root, { linesPerFile = 80, searchBody }) {
  const auto = path.join(root, '.auto');
  const paths = path.join(root, 'packages/files/src');
  const search = path.join(root, 'packages/mcp-compat/src');
  await Promise.all([
    fs.mkdir(auto, { recursive: true }),
    fs.mkdir(paths, { recursive: true }),
    fs.mkdir(search, { recursive: true }),
  ]);
  await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}\n');
  const source = await fs.readFile(BENCH, 'utf8');
  const mutated = source.replace(
    'const LINES_PER_FILE = 80;',
    `const LINES_PER_FILE = ${linesPerFile};`
  );
  if (linesPerFile !== 80) {
    assert.notEqual(mutated, source, 'benchmark fixture should apply its line-count mutation');
  }
  await fs.writeFile(path.join(auto, 'bench.mjs'), mutated);
  await fs.writeFile(
    path.join(paths, 'paths.js'),
    'export function isPathAllowed() { return true; }\n'
  );
  await fs.writeFile(path.join(search, 'search-core.js'), searchBody);
  return path.join(auto, 'bench.mjs');
}

test('benchmark hit-count failure exits nonzero and removes its corpus', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autoresearch-hit-drift-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tmpdir = path.join(root, 'tmp');
  await fs.mkdir(tmpdir);
  const bench = await createBenchFixture(root, {
    searchBody:
      'export async function walkSearch() { return { totalMatches: 0, filesVisited: 0, dirsVisited: 0 }; }\n',
  });
  const result = spawnSync(process.execPath, [bench], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmpdir },
  });
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /hit-count drift: got 0 expected 200/);
  assert.deepEqual(await fs.readdir(tmpdir), []);
});

test('evaluator rejects a shortened corpus generated by a mutated benchmark', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autoresearch-short-corpus-'));
  const evaluator = await fixture();
  t.after(async () => {
    await Promise.all([
      fs.rm(root, { recursive: true, force: true }),
      fs.rm(evaluator.root, { recursive: true, force: true }),
    ]);
  });
  const tmpdir = path.join(root, 'tmp');
  await fs.mkdir(tmpdir);
  const bench = await createBenchFixture(root, {
    linesPerFile: 79,
    searchBody:
      'export async function walkSearch() { return { totalMatches: 200, filesVisited: 1600, dirsVisited: 41 }; }\n',
  });
  await writeScript(evaluator.checks, 'exit 0');
  await writeScript(evaluator.measure, `TMPDIR='${tmpdir}' node '${bench}'`);

  const result = evaluate(evaluator);
  assert.notEqual(result.status, 0);
  assert.match(
    JSON.parse(result.stdout).error,
    /workload drift: corpus_lines expected 128000 got 126400/
  );
  assert.deepEqual(await fs.readdir(tmpdir), []);
});
