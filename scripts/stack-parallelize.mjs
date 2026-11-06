#!/usr/bin/env node
// Replay each stack layer's own commits onto one shared base, in parallel.
// A decision log or generated graph that only exists because of a sibling
// layer is dropped or regenerated. Any other conflict stops the run.
// Rerun is safe: worktrees are replaced, and refs move only after every
// layer matches its expected tree.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAPH_OUTPUTS } from './agent-graph-inputs.mjs';

const DEFAULT_SKIP = ['docs/audit/2026-11-05-stack-to-main-decisions.tsv'];

function parseArgs(argv) {
  const options = {
    repo: process.cwd(),
    base: '',
    layers: [],
    skip: [...DEFAULT_SKIP],
    graph: [...GRAPH_OUTPUTS],
    workRoot: '',
    expect: new Map(),
    updateRef: new Map(),
    linkNodeModules: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value`);
      }
      i += 1;
      return value;
    };
    if (arg === '--repo') options.repo = path.resolve(next());
    else if (arg === '--base') options.base = next();
    else if (arg === '--layer') options.layers.push(parseLayer(next()));
    else if (arg === '--skip') options.skip.push(next());
    else if (arg === '--graph') options.graph.push(next());
    else if (arg === '--work-root') options.workRoot = path.resolve(next());
    else if (arg === '--expect') {
      const [name, tree] = splitOnce(next(), ':');
      options.expect.set(name, tree);
    } else if (arg === '--update-ref') {
      const [name, ref] = splitOnce(next(), '=');
      options.updateRef.set(name, ref);
    } else if (arg === '--link-node-modules') options.linkNodeModules = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!options.base) throw new Error('--base is required');
  if (options.layers.length === 0) throw new Error('at least one --layer is required');
  if (!options.workRoot) {
    options.workRoot = path.join(options.repo, '.stack-parallel');
  }
  const names = new Set();
  for (const layer of options.layers) {
    if (names.has(layer.name)) throw new Error(`duplicate layer ${layer.name}`);
    names.add(layer.name);
  }
  for (const name of options.expect.keys()) {
    if (!names.has(name)) throw new Error(`--expect names unknown layer ${name}`);
  }
  for (const name of options.updateRef.keys()) {
    if (!names.has(name)) throw new Error(`--update-ref names unknown layer ${name}`);
  }
  return options;
}

function parseLayer(value) {
  const [name, list] = splitOnce(value, ':');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`layer name ${name} must be lowercase`);
  }
  const commits = list.split(',').filter(Boolean);
  if (commits.length === 0) throw new Error(`layer ${name} has no commits`);
  return { name, commits };
}

function splitOnce(value, mark) {
  const index = value.indexOf(mark);
  if (index <= 0 || index === value.length - 1) {
    throw new Error(`expected name${mark}value, got ${value}`);
  }
  return [value.slice(0, index), value.slice(index + mark.length)];
}

function git(cwd, args, env = process.env) {
  return new Promise((resolvePromise) => {
    const child = spawn('git', args, { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => {
      resolvePromise({ status: status ?? 1, stdout, stderr });
    });
  });
}

async function gitOk(cwd, args, env) {
  const result = await gitRetry(cwd, args, env);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

async function gitRetry(cwd, args, env) {
  let result = await git(cwd, args, env);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const text = `${result.stderr}${result.stdout}`;
    if (result.status === 0 || !/index\.lock|unable to create/.test(text)) break;
    await new Promise((resolvePromise) => {
      setTimeout(resolvePromise, 40 * (attempt + 1));
    });
    result = await git(cwd, args, env);
  }
  return result;
}

async function removeWorktree(repo, work) {
  await git(repo, ['worktree', 'remove', '--force', work]);
  fs.rmSync(work, { recursive: true, force: true });
  await git(repo, ['worktree', 'prune']);
}

function linkNodeModules(repo, work) {
  const source = path.join(repo, 'node_modules');
  const dest = path.join(work, 'node_modules');
  if (!fs.existsSync(source) || fs.existsSync(dest)) return;
  fs.symlinkSync(source, dest, 'dir');
}

async function unmergedPaths(work) {
  const listed = await gitOk(work, ['diff', '--name-only', '--diff-filter=U']);
  return listed.split('\n').filter(Boolean);
}

async function resolveConflicts(work, skip, graph) {
  const paths = await unmergedPaths(work);
  if (paths.length === 0) return paths;
  const unexpected = paths.filter((file) => !skip.has(file) && !graph.has(file));
  if (unexpected.length > 0) {
    throw new Error(`unexpected conflicts: ${unexpected.join(', ')}`);
  }
  for (const file of paths) {
    if (skip.has(file)) await gitOk(work, ['rm', '-f', '--', file]);
    else {
      await gitOk(work, ['checkout', '--ours', '--', file]);
      await gitOk(work, ['add', '--', file]);
    }
  }
  return paths;
}

async function indexMatchesHead(work) {
  const result = await git(work, ['diff', '--cached', '--quiet']);
  return result.status === 0;
}

async function replayCommit(work, commit, skip, graph) {
  const picked = await gitRetry(work, ['cherry-pick', commit]);
  if (picked.status === 0) return 'applied';
  const conflicted = await resolveConflicts(work, skip, graph);
  if (conflicted.length === 0) {
    throw new Error(`cherry-pick ${commit} failed\n${picked.stderr}${picked.stdout}`);
  }
  if (await indexMatchesHead(work)) {
    await gitOk(work, ['cherry-pick', '--skip']);
    return 'skipped';
  }
  const continued = await gitRetry(work, ['cherry-pick', '--continue'], {
    ...process.env,
    GIT_EDITOR: 'true',
  });
  if (continued.status !== 0) {
    const text = `${continued.stderr}${continued.stdout}`;
    if (/previous cherry-pick is now empty|cherry-pick is now empty/.test(text)) {
      await gitOk(work, ['cherry-pick', '--skip']);
      return 'skipped';
    }
    throw new Error(`cherry-pick --continue ${commit} failed\n${text}`);
  }
  return 'applied';
}

async function prepareLayer(layer, options) {
  const work = path.join(options.workRoot, layer.name);
  await removeWorktree(options.repo, work);
  fs.mkdirSync(options.workRoot, { recursive: true });
  await gitOk(options.repo, ['worktree', 'add', '--detach', work, options.base]);
  if (options.linkNodeModules) linkNodeModules(options.repo, work);
  return work;
}

async function replayLayer(layer, work, options) {
  const skip = new Set(options.skip);
  const graph = new Set(options.graph);
  const applied = [];
  const skipped = [];
  for (const commit of layer.commits) {
    const outcome = await replayCommit(work, commit, skip, graph);
    if (outcome === 'applied') applied.push(commit);
    else skipped.push(commit);
  }
  const head = await gitOk(work, ['rev-parse', 'HEAD']);
  const tree = await gitOk(work, ['rev-parse', 'HEAD^{tree}']);
  return { name: layer.name, head, tree, applied, skipped, work };
}

async function checkedOutRefs(repo) {
  const porcelain = await gitOk(repo, ['worktree', 'list', '--porcelain']);
  return new Set(
    porcelain
      .split('\n')
      .filter((line) => line.startsWith('branch '))
      .map((line) => line.slice('branch '.length))
  );
}

async function mergePairs(repo, base, layers) {
  const pairs = [];
  for (let i = 0; i < layers.length; i += 1) {
    for (let j = i + 1; j < layers.length; j += 1) {
      const left = layers[i];
      const right = layers[j];
      const merged = await git(repo, [
        'merge-tree',
        '--write-tree',
        '--name-only',
        '--messages',
        '--merge-base',
        base,
        left.head,
        right.head,
      ]);
      const lines = merged.stdout
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
      if (merged.status !== 0 && merged.status !== 1) {
        throw new Error(`git merge-tree failed\n${merged.stderr}${merged.stdout}`);
      }
      const conflicts =
        merged.status === 0
          ? []
          : lines
              .slice(1)
              .filter((line) => !line.startsWith('Auto-merging ') && !line.startsWith('CONFLICT '));
      pairs.push({
        left: left.name,
        right: right.name,
        clean: merged.status === 0,
        conflicts,
      });
    }
  }
  return pairs;
}

export async function parallelize(options) {
  const resolvedBase = await gitOk(options.repo, [
    'rev-parse',
    '--verify',
    `${options.base}^{commit}`,
  ]);
  const layers = [];
  for (const layer of options.layers) {
    const commits = [];
    for (const commit of layer.commits) {
      commits.push(await gitOk(options.repo, ['rev-parse', '--verify', `${commit}^{commit}`]));
    }
    layers.push({ name: layer.name, commits });
  }
  // Worktrees share one repository lock, so create them one at a time.
  // Replaying the commits does not share an index, so those run together.
  const works = new Map();
  try {
    for (const layer of layers) {
      works.set(layer.name, await prepareLayer(layer, options));
    }
    const replayed = await Promise.all(
      layers.map((layer) => replayLayer(layer, works.get(layer.name), options))
    );
    for (const layer of replayed) {
      const expected = options.expect.get(layer.name);
      if (expected && layer.tree !== expected) {
        throw new Error(`${layer.name} tree ${layer.tree} does not match ${expected}`);
      }
    }
    const pairs = await mergePairs(options.repo, resolvedBase, replayed);
    const checkedOut = await checkedOutRefs(options.repo);
    for (const [name, ref] of options.updateRef) {
      if (checkedOut.has(ref)) {
        throw new Error(`${ref} is checked out; refusing to move it`);
      }
      const layer = replayed.find((item) => item.name === name);
      await gitOk(options.repo, ['update-ref', ref, layer.head]);
    }
    return {
      base: resolvedBase,
      layers: replayed.map(({ name, head, tree, applied, skipped }) => ({
        name,
        head,
        tree,
        applied,
        skipped,
      })),
      pairs,
    };
  } finally {
    for (const work of works.values()) {
      await removeWorktree(options.repo, work);
    }
    if (fs.existsSync(options.workRoot)) {
      const leftover = fs.readdirSync(options.workRoot);
      if (leftover.length === 0) fs.rmdirSync(options.workRoot);
    }
  }
}

async function main() {
  const report = await parallelize(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
