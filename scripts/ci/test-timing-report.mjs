#!/usr/bin/env node
// Summarise native file summaries or legacy JUnit testcase sums.
// Neither metric is full process wall time or a shard speedup prediction.
// The report is observability only: budgets warn, they never fail the job.
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { summaryFromEvents } from './test-timing-events.mjs';
import { inventoryFromTree } from './test-shard-plan.mjs';

const NAMED_ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

// Attribute values are matched quote-aware so a '>' inside a test name cannot
// end the tag early.
const TESTCASE_TAG = /<testcase\b((?:\s+[A-Za-z_:][-A-Za-z0-9_:.]*\s*=\s*"[^"]*")*)\s*\/?>/g;
const ATTRIBUTE = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g;

export function parseJunit(xml) {
  if (typeof xml !== 'string' || !/<testsuites\b/.test(xml)) {
    throw new Error('not a node:test JUnit report: missing <testsuites>');
  }
  const cases = [];
  for (const tag of xml.matchAll(TESTCASE_TAG)) {
    const attrs = {};
    for (const attr of tag[1].matchAll(ATTRIBUTE)) attrs[attr[1]] = decodeXml(attr[2]);
    const seconds = Number(attrs.time);
    if (!attrs.time?.trim() || !Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`invalid testcase time for ${JSON.stringify(attrs.name ?? '')}`);
    }
    cases.push({ name: attrs.name ?? '', file: attrs.file ?? null, seconds });
  }
  return cases;
}

function displayPath(file, root) {
  // Keep "no identity" distinct from a real path: a fabricated filename here
  // would make a report look complete and let downstream tools treat it as one.
  if (!file) return null;
  const relative = path.relative(root, file);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file;
}

const round = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(seconds * 10)) {
    throw new Error('timing total is outside the supported finite range');
  }
  return Math.round(seconds * 10) / 10;
};

export function summarize(cases, { root = process.cwd() } = {}) {
  const files = new Map();
  for (const testCase of cases) {
    if (!Number.isFinite(testCase.seconds) || testCase.seconds < 0) {
      throw new Error('invalid testcase seconds');
    }
    const file = displayPath(testCase.file, root);
    const entry = files.get(file) ?? { file, tests: 0, seconds: 0, slowest: null };
    entry.tests += 1;
    entry.seconds += testCase.seconds;
    if (!entry.slowest || testCase.seconds > entry.slowest.seconds) {
      entry.slowest = { name: testCase.name, seconds: testCase.seconds };
    }
    files.set(file, entry);
  }
  const byFile = [...files.values()]
    // Code-unit ordering is stable across runner locales/ICU versions. Rows
    // without file identity sort last so a real path is never displaced.
    .sort(
      (a, b) =>
        b.seconds - a.seconds ||
        (a.file === null ? 1 : b.file === null ? -1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
    )
    .map((entry) => ({
      ...entry,
      seconds: round(entry.seconds),
      slowest: entry.slowest && { ...entry.slowest, seconds: round(entry.slowest.seconds) },
    }));
  return {
    tests: cases.length,
    files: byFile.length,
    serial_seconds: round(cases.reduce((sum, testCase) => sum + testCase.seconds, 0)),
    by_file: byFile,
  };
}

export function overBudget(summary, budgetSeconds) {
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) return [];
  return summary.by_file.filter((entry) => entry.seconds > budgetSeconds);
}

function cell(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
}

export function renderMarkdown(
  summary,
  { title = 'Node test timing', top = 15, budgetSeconds } = {}
) {
  if (summary.schema_version === 2) {
    const lines = [
      `### ${title}`, '',
      `${summary.tests} tests in ${summary.files} files. Metric: ${summary.metric} (${summary.node_version}).`,
      'Native child-harness durations, not summed testcase time or full process wall time.',
      '', '| File | Tests | Harness s |', '| --- | ---: | ---: |',
    ];
    for (const entry of [...summary.by_file]
      .sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
      .slice(0, top)) {
      lines.push(`| ${cell(entry.file)} | ${entry.counts.tests} | ${entry.seconds.toFixed(1)} |`);
    }
    const over = overBudget(summary, budgetSeconds);
    if (budgetSeconds !== undefined) lines.push('', `${over.length} file(s) exceed the ${budgetSeconds}s per-file budget.`);
    return `${lines.join('\n')}\n`;
  }
  const lines = [
    `### ${title}`,
    '',
    `${summary.tests} tests in ${summary.files} files, ${summary.serial_seconds}s summed test time.`,
  ];
  const over = overBudget(summary, budgetSeconds);
  if (Number.isFinite(budgetSeconds) && budgetSeconds > 0) {
    lines.push(
      over.length
        ? `**${over.length} file(s) exceed the ${budgetSeconds}s per-file budget.** Split them or make them cheaper.`
        : `Every file is within the ${budgetSeconds}s per-file budget.`
    );
  }
  lines.push(
    '',
    '| File | Tests | Serial s | Slowest test | s |',
    '| --- | ---: | ---: | --- | ---: |'
  );
  for (const entry of summary.by_file.slice(0, top)) {
    // Rendered here only; the JSON keeps null so a missing identity stays visible.
    const label = entry.file === null ? '(no file identity)' : entry.file;
    lines.push(
      `| ${cell(label)} | ${entry.tests} | ${entry.seconds} | ${cell(entry.slowest?.name ?? '')} | ${entry.slowest?.seconds ?? ''} |`
    );
  }
  return `${lines.join('\n')}\n`;
}

export function parseArgs(argv) {
  const options = {
    inputs: [],
    top: 15,
    budgetSeconds: undefined,
    summary: null,
    json: null,
    title: undefined,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined) throw new Error(`${arg} requires a value`);
      return next;
    };
    if (arg === '--top') options.top = Number(value());
    else if (arg === '--file-budget-seconds') options.budgetSeconds = Number(value());
    else if (arg === '--summary') options.summary = value();
    else if (arg === '--json') options.json = value();
    else if (arg === '--title') options.title = value();
    else if (arg === '--events') options.events = value();
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else options.inputs.push(arg);
  }
  if (!options.inputs.length && !options.events) throw new Error('at least one JUnit report path is required');
  if (!Number.isInteger(options.top) || options.top < 1)
    throw new Error('--top must be a positive integer');
  if (
    options.budgetSeconds !== undefined &&
    (!Number.isFinite(options.budgetSeconds) || options.budgetSeconds <= 0)
  ) {
    throw new Error('--file-budget-seconds must be a positive number');
  }
  return options;
}

function refuseAliases(inputs, outputs) {
  const identity = (file) => {
    const absolute = path.resolve(file);
    return existsSync(absolute) ? realpathSync(absolute)
      : path.join(realpathSync(path.dirname(absolute)), path.basename(absolute));
  };
  const aliases = (a, b) => identity(a) === identity(b) ||
    (existsSync(a) && existsSync(b) && statSync(a).dev === statSync(b).dev &&
      statSync(a).ino === statSync(b).ino);
  for (let i = 0; i < outputs.length; i++) {
    if ([...inputs, ...outputs.slice(0, i)].some((input) => aliases(input, outputs[i]))) {
      throw new Error('timing input/output collision');
    }
  }
}

export function main(
  argv = process.argv.slice(2),
  { root = process.cwd(), log = console.log } = {}
) {
  const options = parseArgs(argv);
  refuseAliases([...options.inputs, ...(options.events ? [options.events] : [])],
    [options.summary, options.json].filter(Boolean));
  const present = options.inputs.filter((file) => existsSync(file));
  for (const missing of options.inputs.filter((file) => !present.includes(file))) {
    log(
      `::notice title=Test timing::no JUnit report at ${missing}; the test step did not produce one`
    );
  }
  if (!present.length && !options.events) return 0;
  // Explicit event input never falls back to JUnit on incomplete/broken evidence.
  const summary = options.events
    ? summaryFromEvents(readFileSync(options.events, 'utf8'), inventoryFromTree(root))
    : summarize(present.flatMap((file) => parseJunit(readFileSync(file, 'utf8'))), { root });
  const markdown = renderMarkdown(summary, {
    title: options.title,
    top: options.top,
    budgetSeconds: options.budgetSeconds,
  });
  log(markdown);
  for (const entry of overBudget(summary, options.budgetSeconds)) {
    log(
      `::warning title=Test file over budget::${entry.file} took ${entry.seconds}s ${summary.schema_version === 2 ? 'in its native test harness' : 'serially'} (budget ${options.budgetSeconds}s)`
    );
  }
  if (options.summary) appendFileSync(options.summary, markdown);
  if (options.json) {
    writeFileSync(
      options.json,
      `${JSON.stringify({ schema_version: 1, budget_seconds: options.budgetSeconds ?? null, ...summary }, null, 2)}\n`
    );
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`test-timing-report: ${error.message}`);
    process.exitCode = 2;
  }
}
