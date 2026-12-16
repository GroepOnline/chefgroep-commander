#!/usr/bin/env node
// Offline inventory reconciliation and native-summary validation; never executes tests.
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSummaryTiming } from './test-timing-events.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Deliberately recognize the current canonical command, not arbitrary shell syntax.
const SHARDED_JUNIT =
  '${COMMANDER_TEST_JUNIT:-node-tests-junit${COMMANDER_TEST_SHARD:+-shard-${COMMANDER_TEST_SHARD%/*}-${COMMANDER_TEST_SHARD#*/}}.xml}';
const PREFIX =
  'DD_TRACE_ENABLED=false node --test --test-shard="${COMMANDER_TEST_SHARD:-1/1}" --test-reporter spec --test-reporter-destination stdout --test-reporter junit --test-reporter-destination "' +
  SHARDED_JUNIT +
  '" --test-reporter ./scripts/ci/test-timing-events.mjs --test-reporter-destination "' +
  SHARDED_JUNIT +
  '.events.jsonl" ';
const SUFFIX = ' && npm run check:convergence';

function safePath(file) {
  return (
    typeof file === 'string' &&
    /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(file)
  );
}

export function inventoryFromTree(root = ROOT) {
  const script = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts?.test;
  if (typeof script !== 'string' || !script.startsWith(PREFIX) || !script.endsWith(SUFFIX)) {
    throw new Error('unsupported canonical npm test command');
  }
  const operands = script.slice(PREFIX.length, -SUFFIX.length);
  // Reuse the directory-glob grammar from tests/ci/test-glob-coverage.test.mjs,
  // extended only for scripts/ci and the existing explicit workspace-contract file.
  // A whole-string allowlist avoids a second, partial shell tokenizer.
  const operand =
    '(?:(?:tests/[A-Za-z0-9_-]+|scripts/ci)/\\*\\.test\\.mjs|scripts/workspace-contract\\.test\\.cjs)';
  if (!new RegExp(`^${operand}(?: ${operand})*$`).test(operands)) {
    throw new Error('unsupported canonical test operands');
  }
  // The guard detects symlinks inside the tree, not in the root prefix:
  // callers may hand in a symlinked root (tmpdir aliases, symlinked cwd).
  const realRoot = realpathSync(root);
  const files = [];
  for (const pattern of operands.split(' ')) {
    const matches = pattern.includes('*')
      ? readdirSync(path.join(root, path.posix.dirname(pattern)))
          .filter((name) => !name.startsWith('.') && name.endsWith('.test.mjs'))
          .map((name) => `${path.posix.dirname(pattern)}/${name}`)
      : [pattern];
    if (!matches.length) throw new Error('canonical test glob matched no files');
    for (const file of matches) {
      const absolute = path.join(root, file);
      if (
        !safePath(file) ||
        !statSync(absolute).isFile() ||
        realpathSync(absolute) !== path.join(realRoot, file)
      ) {
        throw new Error('unsafe canonical test file');
      }
      files.push(file);
    }
  }
  if (!files.length || new Set(files).size !== files.length) {
    throw new Error('empty or duplicate canonical inventory');
  }
  return files.sort(compare);
}

export function planShards(timing, inventory, count) {
  if (
    !Array.isArray(inventory) ||
    !inventory.length ||
    inventory.some((file) => !safePath(file)) ||
    new Set(inventory).size !== inventory.length
  ) {
    throw new Error('invalid inventory');
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > inventory.length) {
    throw new Error('shard count must be a positive integer no greater than file count');
  }
  const native = timing?.schema_version === 2;
  if (native) validateSummaryTiming(timing);
  if (!timing || ![1, 2].includes(timing.schema_version) || !Array.isArray(timing.by_file)) {
    throw new Error('expected schema_version 1 or 2 timing JSON with by_file array');
  }
  const expected = new Set(inventory);
  const seen = new Set();
  let total = 0;
  const rows = timing.by_file.map((row) => {
    // A report whose testcases carried no file identity collapses into one row
    // with no usable path. That is a runtime/reporter problem, not bad input,
    // so name it instead of reporting a generic path failure.
    if (!row || row.file === undefined || row.file === null || row.file === '') {
      throw new Error(
        'timing rows carry no file identity: the JUnit testcases had no file attribute, ' +
          'use native test:summary evidence or a JUnit reporter that emits file attributes'
      );
    }
    if (!safePath(row.file)) throw new Error(`unsafe timing path ${JSON.stringify(row.file)}`);
    if (!expected.has(row.file)) throw new Error('unknown timing file');
    if (seen.has(row.file)) throw new Error('duplicate timing file');
    seen.add(row.file);
    if (typeof row.seconds !== 'number' || !Number.isFinite(row.seconds) || row.seconds < 0) {
      throw new Error('invalid per-file seconds');
    }
    return { file: row.file, seconds: row.seconds };
  });
  if (seen.size !== expected.size) throw new Error('missing timing files');
  rows.sort((a, b) => b.seconds - a.seconds || compare(a.file, b.file));
  // Sum in the same deterministic order, including floating-point rounding.
  for (const row of rows) {
    total += row.seconds;
    if (!Number.isFinite(total)) throw new Error('aggregate timing overflow');
  }
  const load = native ? 'summed_file_harness_seconds' : 'summed_testcase_seconds';
  const shards = Array.from({ length: count }, (_, index) => ({
    index,
    [load]: 0,
    files: [],
  }));
  for (const row of rows) {
    const shard = shards.reduce((best, candidate) =>
      candidate[load] < best[load] ? candidate : best
    );
    shard[load] += row.seconds;
    if (!Number.isFinite(shard[load])) throw new Error('shard timing overflow');
    shard.files.push(row);
  }
  return {
    schema_version: native ? 2 : 1,
    ...(native ? { metric: timing.metric } : {}),
    status: 'advisory offline/local-only dry-run; never routing or test selection',
    validation_scope: native
      ? 'native summary structure and per-file inventory reconciliation'
      : 'per-file inventory reconciliation only',
    limitations: [
      'No certified CI evidence, successful complete CI run, provenance or source fingerprint match is certified.',
      native
        ? 'Native child-harness durations omit process startup and pre-harness work; not full process wall times or speedup claims.'
        : 'Summed testcase times may overlap for nested tests; these are not wall-clock estimates or speedup claims.',
      'No tests or input commands are executed; this is not an execute-ready manifest.',
    ],
    algorithm: 'LPT; descending seconds, code-unit path ties, lowest shard index ties',
    file_count: inventory.length,
    [load]: total,
    shards,
  };
}

function identity(file) {
  const absolute = path.resolve(file);
  return existsSync(absolute)
    ? realpathSync(absolute)
    : path.join(realpathSync(path.dirname(absolute)), path.basename(absolute));
}

export function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (
      !['--input', '--shards', '--output'].includes(key) ||
      options[key] !== undefined ||
      !argv[i + 1] ||
      argv[i + 1].startsWith('--')
    ) {
      throw new Error('usage: --input timing.json --shards N [--output plan.json|-]');
    }
    options[key] = argv[i + 1];
  }
  if (!options['--input'] || !/^[1-9][0-9]*$/.test(options['--shards'] ?? '')) {
    throw new Error('--input and positive integer --shards are required');
  }
  const input = options['--input'];
  const output = options['--output'] ?? '-';
  if (output !== '-') {
    if (
      identity(input) === identity(output) ||
      (existsSync(output) &&
        statSync(input).dev === statSync(output).dev &&
        statSync(input).ino === statSync(output).ino)
    ) {
      throw new Error('input/output collision');
    }
  }
  const plan = planShards(
    JSON.parse(readFileSync(input, 'utf8')),
    inventoryFromTree(),
    Number(options['--shards'])
  );
  const json = `${JSON.stringify(plan, null, 2)}\n`;
  // Nothing touches output until all reconciliation and serialization succeeds.
  if (output === '-') process.stdout.write(json);
  else writeFileSync(output, json);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`test-shard-plan: ${error.message}`);
    process.exitCode = 2;
  }
}
