#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathAllowed } from '../packages/files/src/paths.js';
import { walkSearch } from '../packages/mcp-compat/src/search-core.js';

const CORPUS_VERSION = 2;
const WARMUP_RUNS = 1;
const INNER_RUNS = 9;
const DIRS = 40;
const FILES_PER_DIR = 40;
const LINES_PER_FILE = 80;
const NEEDLE = 'CHE_NEEDLE';
const NEEDLE_EVERY = 8;
const MAX_RESULTS = 2000;

const tmpRoot = process.env.TMPDIR || path.join(process.env.HOME, 'tmp');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function fillerLine(i) {
  return `const x${i} = ${i}; // filler line for search corpus density`;
}

async function ensureCorpus(corpusRoot) {
  const metaPath = path.join(corpusRoot, 'meta.json');
  const tree = path.join(corpusRoot, 'tree');
  await fs.mkdir(tree, { recursive: true });

  let expectedHits = 0;
  let fileIndex = 0;
  let corpusLines = 0;
  let corpusBytes = 0;
  for (let d = 0; d < DIRS; d += 1) {
    const dir = path.join(tree, `d${String(d).padStart(2, '0')}`);
    await fs.mkdir(dir);
    for (let f = 0; f < FILES_PER_DIR; f += 1) {
      const lines = [];
      for (let i = 0; i < LINES_PER_FILE; i += 1) lines.push(fillerLine(i));
      if (fileIndex % NEEDLE_EVERY === 0) {
        lines[10] = `export const mark = '${NEEDLE}';`;
        expectedHits += 1;
      }
      const content = `${lines.join('\n')}\n`;
      corpusLines += lines.length;
      corpusBytes += Buffer.byteLength(content);
      await fs.writeFile(path.join(dir, `f${String(f).padStart(2, '0')}.txt`), content);
      fileIndex += 1;
    }
  }

  const decoy = path.join(tree, 'node_modules', 'pkg');
  await fs.mkdir(decoy, { recursive: true });
  await fs.writeFile(path.join(decoy, 'hidden.txt'), `${NEEDLE}\n`);

  const outside = path.join(corpusRoot, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.txt'), `${NEEDLE}\n`);
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(tree, 'escape.txt'));

  const meta = {
    version: CORPUS_VERSION,
    expected_hits: expectedHits,
    files: fileIndex,
    lines: corpusLines,
    bytes: corpusBytes,
    dirs: DIRS,
    needle: NEEDLE,
  };
  await fs.writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

function makeValidate(root) {
  const allowed = [root];
  return async (p) => {
    const real = await fs.realpath(p);
    if (!isPathAllowed(real, allowed)) {
      throw new Error('denied');
    }
    return real;
  };
}

await fs.mkdir(tmpRoot, { recursive: true });
const corpusRoot = await fs.mkdtemp(path.join(tmpRoot, 'chefgroep-commander-autoresearch-'));
try {
  const meta = await ensureCorpus(corpusRoot);
  const tree = path.join(corpusRoot, 'tree');
  const validatePath = makeValidate(tree);

  async function once() {
    const result = await walkSearch({
      rootPath: tree,
      pattern: NEEDLE,
      searchType: 'content',
      ignoreCase: false,
      literalSearch: true,
      maxResults: MAX_RESULTS,
      validatePath,
    });
    if (result.totalMatches !== meta.expected_hits) {
      throw new Error(`hit-count drift: got ${result.totalMatches} expected ${meta.expected_hits}`);
    }
    return result;
  }

  let last;
  for (let i = 0; i < WARMUP_RUNS; i += 1) {
    last = await once();
  }

  const samples = [];
  for (let i = 0; i < INNER_RUNS; i += 1) {
    const t0 = process.hrtime.bigint();
    last = await once();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }

  const searchMs = median(samples);
  console.log(`METRIC search_ms=${searchMs.toFixed(3)}`);
  console.log(`METRIC hits=${last.totalMatches}`);
  console.log(`METRIC files_visited=${last.filesVisited}`);
  console.log(`METRIC dirs_visited=${last.dirsVisited}`);
  console.log(`METRIC min_ms=${Math.min(...samples).toFixed(3)}`);
  console.log(`METRIC p95_ms=${percentile(samples, 95).toFixed(3)}`);
  console.log(`METRIC inner_runs=${INNER_RUNS}`);
  console.log(`METRIC corpus_files=${meta.files}`);
  console.log(`METRIC corpus_lines=${meta.lines}`);
  console.log(`METRIC corpus_bytes=${meta.bytes}`);
} finally {
  await fs.rm(corpusRoot, { recursive: true, force: true });
}
