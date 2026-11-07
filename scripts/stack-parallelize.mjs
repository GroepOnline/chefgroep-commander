#!/usr/bin/env node
// Replay each layer onto an immutable base in newly owned worktrees. Skipped
// paths retain the base contents; generated graphs are rebuilt by normal hooks.
// Publish only verified trees, using one compare-and-swap ref transaction.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAPH_OUTPUTS } from './agent-graph-inputs.mjs';

const DEFAULT_SKIP = ['docs/audit/2026-11-05-stack-to-main-decisions.tsv'];

function splitOnce(value, mark) {
  const index = value.indexOf(mark);
  if (index <= 0 || index === value.length - 1) {
    throw new Error(`expected name${mark}value, got ${value}`);
  }
  return [value.slice(0, index), value.slice(index + mark.length)];
}

function parseArgs(argv) {
  const options = { layers: [], skip: [...DEFAULT_SKIP], graph: [...GRAPH_OUTPUTS] };
  options.expect = new Map();
  options.updateRef = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--repo') options.repo = next();
    else if (arg === '--base') options.base = next();
    else if (arg === '--layer') {
      const [name, list] = splitOnce(next(), ':');
      options.layers.push({ name, commits: list.split(',') });
    } else if (arg === '--skip') options.skip.push(next());
    else if (arg === '--graph') options.graph.push(next());
    else if (arg === '--work-root') options.workRoot = next();
    else if (arg === '--expect' || arg === '--update-ref') {
      const [name, value] = splitOnce(next(), arg === '--expect' ? ':' : '=');
      const map = arg === '--expect' ? options.expect : options.updateRef;
      if (map.has(name)) throw new Error(`duplicate ${arg} for ${name}`);
      map.set(name, value);
    } else if (arg === '--link-node-modules') options.linkNodeModules = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

function validateOptions(input) {
  const options = {
    repo: path.resolve(input.repo ?? process.cwd()),
    base: input.base,
    layers: (input.layers ?? []).map((layer) => ({
      name: layer.name,
      commits: [...(layer.commits ?? [])],
    })),
    skip: [...(input.skip ?? DEFAULT_SKIP)],
    graph: [...(input.graph ?? GRAPH_OUTPUTS)],
    workRoot: input.workRoot ? path.resolve(input.workRoot) : '',
    expect: new Map(input.expect),
    updateRef: new Map(input.updateRef),
    linkNodeModules: input.linkNodeModules === true,
  };
  if (typeof options.base !== 'string' || !options.base) throw new Error('--base is required');
  if (options.layers.length === 0) throw new Error('at least one --layer is required');
  const names = new Set();
  for (const layer of options.layers) {
    if (typeof layer.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(layer.name)) {
      throw new Error(`invalid layer name ${layer.name}`);
    }
    if (names.has(layer.name)) throw new Error(`duplicate layer ${layer.name}`);
    names.add(layer.name);
    if (!layer.commits.length || layer.commits.some((item) => typeof item !== 'string' || !item)) {
      throw new Error(`layer ${layer.name} has no valid commits`);
    }
  }
  for (const file of [...options.skip, ...options.graph]) {
    if (
      typeof file !== 'string' ||
      !file ||
      file.startsWith('/') ||
      file.includes('\\') ||
      file.includes('\0') ||
      file.split('/').some((part) => !part || ['.', '..', '.git'].includes(part))
    )
      throw new Error(`expected a repository-relative file path, got ${file}`);
  }
  for (const [name, tree] of options.expect) {
    if (!names.has(name)) throw new Error(`--expect names unknown layer ${name}`);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) {
      throw new Error(`--expect ${name} needs a full tree object ID`);
    }
  }
  const refs = new Set();
  for (const [name, ref] of options.updateRef) {
    if (!names.has(name)) throw new Error(`--update-ref names unknown layer ${name}`);
    if (!options.expect.has(name)) throw new Error(`--update-ref ${name} requires --expect`);
    if (
      typeof ref !== 'string' ||
      !ref.startsWith('refs/heads/') ||
      /^refs\/heads\/(main|master)$/.test(ref)
    ) {
      throw new Error(`ref ${ref} must name a non-default local branch`);
    }
    if (refs.has(ref)) throw new Error(`duplicate destination ref ${ref}`);
    refs.add(ref);
  }
  return options;
}

function childEnv() {
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1' };
  // A caller may itself be a hook in another worktree. Never inherit its index.
  for (const name of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_PREFIX',
  ])
    delete env[name];
  return env;
}

function run(cwd, command, args, input) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.on('close', (status) => resolvePromise({ status: status ?? 1, stdout, stderr }));
    child.stdin.end(input);
  });
}

const git = (cwd, args, input) => run(cwd, 'git', args, input);

async function gitOk(cwd, args, input) {
  const result = await git(cwd, args, input);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function identity(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(`${file} is not an owned directory`);
  return `${stat.dev}:${stat.ino}`;
}

function createWorkRoot(repo, requested) {
  let workRoot;
  if (requested) {
    const parent = fs.realpathSync(path.dirname(requested));
    workRoot = path.join(parent, path.basename(requested));
    if (inside(repo, workRoot)) throw new Error('work root must be outside the repository');
    // Exclusive creation is intentional: reruns must never replace existing data.
    fs.mkdirSync(workRoot);
  } else {
    const parent = fs.realpathSync(os.tmpdir());
    if (inside(repo, parent)) throw new Error('temporary work root must be outside the repository');
    workRoot = fs.mkdtempSync(path.join(parent, 'commander-stack-'));
  }
  return { path: workRoot, identity: identity(workRoot) };
}

async function checkHooks(work, options, initialize = false, required) {
  const configured = await git(work, ['config', '--path', '--get', 'core.hooksPath']);
  if (configured.status !== 0 && configured.status !== 1)
    throw new Error(`cannot inspect hooks: ${configured.stderr}`);
  const hooksPath = configured.stdout.trim();
  if (required) {
    if (hooksPath !== required.hooksPath)
      throw new Error('required commit hook configuration changed');
    for (const file of required.files) {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new Error(`required commit hook is missing or not a regular file: ${file}`);
      }
    }
  }
  const files = [];
  const huskyHook = path.join(work, '.husky', 'pre-commit');
  if (fs.existsSync(huskyHook)) {
    if (!fs.statSync(huskyHook).isFile())
      throw new Error(`required commit hook is not a regular file: ${huskyHook}`);
    files.push(huskyHook);
    if (process.env.HUSKY === '0') throw new Error('HUSKY=0 would bypass required commit hooks');
    if (!hooksPath || path.resolve(work, hooksPath) !== path.join(work, '.husky', '_')) {
      throw new Error('Husky requires core.hooksPath=.husky/_');
    }
    const shim = path.join(work, '.husky', '_', 'pre-commit');
    if (!fs.existsSync(shim) && initialize && options.linkNodeModules) {
      const packagePath = path.join(options.repo, 'node_modules', 'husky', 'package.json');
      const manifest = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.husky;
      if (!bin) throw new Error('installed Husky has no CLI');
      const result = await run(work, process.execPath, [
        path.resolve(path.dirname(packagePath), bin),
      ]);
      if (result.status !== 0)
        throw new Error(`Husky initialization failed\n${result.stderr}${result.stdout}`);
    }
    if (!fs.existsSync(shim))
      throw new Error('missing Husky shim; use --link-node-modules with installed dependencies');
    fs.accessSync(shim, fs.constants.X_OK);
  }
  if (hooksPath) {
    const directory = path.resolve(work, hooksPath);
    if (!fs.existsSync(directory))
      throw new Error(`configured hooks directory is missing: ${directory}`);
    const preCommit = path.join(directory, 'pre-commit');
    if (fs.existsSync(preCommit)) {
      if (!fs.statSync(preCommit).isFile())
        throw new Error(`required commit hook is not a regular file: ${preCommit}`);
      fs.accessSync(preCommit, fs.constants.X_OK);
      files.push(preCommit);
    }
  }
  return { hooksPath, files };
}

async function prepareLayer(layer, options, root, owned) {
  const work = path.join(root.path, layer.name);
  const added = await git(options.repo, ['worktree', 'add', '--detach', work, options.base]);
  // A failing post-checkout hook can leave a registered worktree behind.
  if (fs.existsSync(path.join(work, '.git'))) owned.set(work, identity(work));
  if (added.status !== 0) throw new Error(`worktree add failed\n${added.stderr}${added.stdout}`);
  if (options.linkNodeModules) {
    const source = path.join(options.repo, 'node_modules');
    if (!fs.existsSync(source))
      throw new Error('install repository dependencies before --link-node-modules');
    fs.symlinkSync(source, path.join(work, 'node_modules'), 'dir');
  }
  return { work, hooks: await checkHooks(work, options, true) };
}

async function pathsChanged(work, unmerged = false) {
  const args = unmerged
    ? ['diff', '--diff-filter=U', '--name-only', '-z']
    : ['diff', 'HEAD', '--name-only', '-z'];
  const result = await git(work, args);
  if (result.status !== 0) throw new Error(`cannot list changed paths: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean);
}

async function restorePath(work, source, file) {
  const present = await gitOk(work, ['ls-tree', '-z', '--name-only', source, '--', file]);
  if (present)
    await gitOk(work, ['restore', '--source', source, '--staged', '--worktree', '--', file]);
  else await gitOk(work, ['rm', '-rf', '--ignore-unmatch', '--', file]);
}

async function replayCommit(work, commit, options, hooks) {
  const picked = await git(work, ['cherry-pick', '--no-commit', commit]);
  const conflicts = await pathsChanged(work, true);
  const skip = new Set(options.skip);
  const graph = new Set(options.graph);
  const unexpected = conflicts.filter((file) => !skip.has(file) && !graph.has(file));
  if (unexpected.length) throw new Error(`unexpected conflicts: ${unexpected.join(', ')}`);
  if (picked.status !== 0 && !conflicts.length) {
    throw new Error(`cherry-pick ${commit} failed\n${picked.stderr}${picked.stdout}`);
  }
  // Filter clean changes as well as conflicts, retaining existing base data.
  for (const file of await pathsChanged(work)) {
    if (skip.has(file)) await restorePath(work, options.base, file);
    else if (graph.has(file)) await restorePath(work, 'HEAD', file);
  }
  const index = await git(work, ['diff', '--cached', '--quiet']);
  if (index.status > 1) throw new Error(`cannot inspect index: ${index.stderr}`);
  if (index.status === 0) {
    if ((await git(work, ['rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD'])).status === 0) {
      await gitOk(work, ['cherry-pick', '--quit']);
    }
    return 'skipped';
  }
  await checkHooks(work, options, false, hooks);
  // git cherry-pick's implicit commit does not run pre-commit. An explicit
  // commit is necessary for the repository's validation and graph hooks.
  await gitOk(work, ['commit', '-C', commit]);
  const dirty = await git(work, ['diff', 'HEAD', '--quiet']);
  if (dirty.status !== 0) throw new Error(`commit hooks left tracked changes in ${work}`);
  return 'applied';
}

async function replayLayer(layer, { work, hooks }, options) {
  const applied = [];
  const skipped = [];
  for (const commit of layer.commits) {
    const outcome = await replayCommit(work, commit, options, hooks);
    (outcome === 'applied' ? applied : skipped).push(commit);
  }
  const head = await gitOk(work, ['rev-parse', 'HEAD']);
  const tree = await gitOk(work, ['rev-parse', 'HEAD^{tree}']);
  return { name: layer.name, head, tree, applied, skipped };
}

async function checkedOutRefs(repo) {
  const porcelain = await gitOk(repo, ['worktree', 'list', '--porcelain']);
  return new Set(
    porcelain
      .split('\n')
      .filter((line) => line.startsWith('branch '))
      .map((line) => line.slice(7))
  );
}

async function prepareRefs(options) {
  const checkedOut = await checkedOutRefs(options.repo);
  const remoteDefault = await git(options.repo, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  const defaultRef = remoteDefault.stdout.trim().replace(/^refs\/remotes\/origin\//, 'refs/heads/');
  const previous = new Map();
  for (const [name, ref] of options.updateRef) {
    await gitOk(options.repo, ['check-ref-format', ref]);
    if (ref === defaultRef) throw new Error(`ref ${ref} is the default branch`);
    if (checkedOut.has(ref)) throw new Error(`${ref} is checked out; refusing to move it`);
    if ((await git(options.repo, ['symbolic-ref', '-q', ref])).status === 0) {
      throw new Error(`ref ${ref} is symbolic; refusing to move its target`);
    }
    const old = await git(options.repo, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      ref,
    ]);
    if (old.status !== 0 && old.status !== 1)
      throw new Error(`cannot inspect ${ref}: ${old.stderr}`);
    previous.set(name, old.status === 0 ? old.stdout.trim() : '0'.repeat(options.base.length));
  }
  return previous;
}

// `git merge-tree --name-only --messages` prints the tree OID, the conflicted
// paths, a blank line, and then informational merge messages. Split on that
// separator first: filtering message prefixes is not enough, because other
// merge-ort messages ("Path updated: ... moving it to ...") look like paths and
// would be reported as conflicts.
export function parseMergeTreeReport(stdout, status) {
  if (status !== 0 && status !== 1)
    throw new Error(`unexpected merge-tree status ${status}\n${stdout}`);
  if (status === 0) return [];
  const [fileSection = ''] = String(stdout).split('\n\n');
  return fileSection.split('\n').filter(Boolean).slice(1);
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
      if (merged.status !== 0 && merged.status !== 1)
        throw new Error(`git merge-tree failed\n${merged.stderr}${merged.stdout}`);
      pairs.push({
        left: left.name,
        right: right.name,
        clean: merged.status === 0,
        conflicts: parseMergeTreeReport(merged.stdout, merged.status),
      });
    }
  }
  return pairs;
}

async function publishRefs(options, previous, layers) {
  if (!options.updateRef.size) return;
  const checkedOut = await checkedOutRefs(options.repo);
  const commands = ['start'];
  for (const [name, ref] of options.updateRef) {
    if (checkedOut.has(ref)) throw new Error(`${ref} is checked out; refusing to move it`);
    const layer = layers.find((item) => item.name === name);
    commands.push(`update ${ref} ${layer.head} ${previous.get(name)}`);
  }
  // Hold Git's transaction locks while checking ref kind. An OID-only CAS
  // would otherwise overwrite a concurrent conversion to a symbolic ref
  // whose target happens to resolve to the same old commit.
  commands.push('prepare', '');
  const child = spawn('git', ['update-ref', '--no-deref', '--stdin'], {
    cwd: options.repo,
    env: childEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let pending = '';
  let validation = Promise.resolve();
  let validationError;
  const done = new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.on('close', (status) => resolvePromise(status ?? 1));
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (line !== 'prepare: ok') continue;
      validation = (async () => {
        try {
          const active = await checkedOutRefs(options.repo);
          for (const ref of options.updateRef.values()) {
            if (active.has(ref)) throw new Error(`${ref} is checked out; refusing to move it`);
            const symbolic = await git(options.repo, ['symbolic-ref', '-q', ref]);
            if (symbolic.status === 0)
              throw new Error(`ref ${ref} became symbolic; refusing to replace it`);
            if (symbolic.status !== 1)
              throw new Error(`cannot inspect ref ${ref}: ${symbolic.stderr}`);
          }
          child.stdin.end('commit\n');
        } catch (error) {
          validationError = error;
          child.stdin.end('abort\n');
        }
      })();
    }
  });
  child.stdin.write(commands.join('\n'));
  let status;
  try {
    status = await done;
  } finally {
    child.stdin.destroy();
    await validation;
  }
  if (validationError) throw validationError;
  if (status !== 0 || !stdout.split('\n').includes('commit: ok')) {
    throw new Error(`git update-ref transaction failed\n${stderr}${stdout}`);
  }
}

async function cleanup(options, root, owned) {
  const failures = [];
  for (const [work, expected] of owned) {
    try {
      if (identity(root.path) !== root.identity || identity(work) !== expected)
        throw new Error(`owned worktree was replaced: ${work}`);
      await gitOk(options.repo, ['worktree', 'remove', '--force', work]);
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    if (identity(root.path) !== root.identity) throw new Error('owned work root was replaced');
    fs.rmdirSync(root.path); // Refuse unexpected files instead of recursively deleting them.
  } catch (error) {
    failures.push(error);
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      `cleanup incomplete: ${failures.map((error) => error.message).join('; ')}`
    );
}

export async function parallelize(input) {
  const options = validateOptions(input);
  options.repo = fs.realpathSync(await gitOk(options.repo, ['rev-parse', '--show-toplevel']));
  options.base = await gitOk(options.repo, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${options.base}^{commit}`,
  ]);
  for (const layer of options.layers) {
    for (let i = 0; i < layer.commits.length; i += 1) {
      layer.commits[i] = await gitOk(options.repo, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${layer.commits[i]}^{commit}`,
      ]);
    }
  }
  for (const tree of options.expect.values()) {
    if ((await gitOk(options.repo, ['cat-file', '-t', tree])) !== 'tree')
      throw new Error(`${tree} is not a tree object`);
  }
  const previous = await prepareRefs(options);
  const root = createWorkRoot(options.repo, options.workRoot);
  const owned = new Map();
  let failure;
  try {
    const works = new Map();
    // Preparation and Husky setup share configuration; replay uses separate indexes.
    for (const layer of options.layers)
      works.set(layer.name, await prepareLayer(layer, options, root, owned));
    const settled = await Promise.allSettled(
      options.layers.map((layer) => replayLayer(layer, works.get(layer.name), options))
    );
    const rejected = settled.filter((item) => item.status === 'rejected');
    if (rejected.length)
      throw new AggregateError(
        rejected.map((item) => item.reason),
        rejected.map((item) => item.reason.message).join('\n')
      );
    const layers = settled.map((item) => item.value);
    for (const layer of layers) {
      const expected = options.expect.get(layer.name);
      if (expected && layer.tree !== expected)
        throw new Error(`${layer.name} tree ${layer.tree} does not match ${expected}`);
    }
    const pairs = await mergePairs(options.repo, options.base, layers);
    await publishRefs(options, previous, layers);
    return { base: options.base, layers, pairs };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await cleanup(options, root, owned);
    } catch (error) {
      if (failure)
        throw new AggregateError([failure, error], `${failure.message}\n${error.message}`);
      throw error;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  parallelize(parseArgs(process.argv.slice(2)))
    .then((report) => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
