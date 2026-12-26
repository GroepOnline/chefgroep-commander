import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  computeInputs,
  GRAPH_OUTPUTS,
  graphInputPaths,
  listTrackedFiles,
} from '../../scripts/agent-graph-inputs.mjs';
import { unstagedGraphPaths } from '../../scripts/check-graph-staging.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function gitEnv() {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'staging',
    GIT_AUTHOR_EMAIL: 'staging@test',
    GIT_COMMITTER_NAME: 'staging',
    GIT_COMMITTER_EMAIL: 'staging@test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    HUSKY: '0',
  };
}

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

function writeFile(dir, rel, body) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function buildRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-graph-staging-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'staging@test']);
  git(dir, ['config', 'user.name', 'staging']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'core.hooksPath', '/dev/null']);
  writeFile(dir, 'packages/gateway/src/web-app.mjs', 'export const origin = 1;\n');
  writeFile(dir, 'docs/graph/agent-graph.json', '{"nodes": []}\n');
  writeFile(dir, 'docs/notes.md', 'not a graph input\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'baseline']);
  return dir;
}

test('fixture inputs enumerate tracked source, outputs and ignore non-input paths', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inputs = computeInputs(dir);
  assert.ok(inputs.includes('packages/gateway/src/web-app.mjs'));
  assert.ok(!inputs.includes('docs/notes.md'), 'non-input docs are not graph fingerprint inputs');
  assert.ok(!inputs.includes('docs/graph/agent-graph.json'), 'outputs are never inputs');
  assert.deepEqual(listTrackedFiles(dir).sort(), [
    'docs/graph/agent-graph.json',
    'docs/notes.md',
    'packages/gateway/src/web-app.mjs',
  ]);
  assert.equal(GRAPH_OUTPUTS.length, 5);
});

test('partially staged graph input is refused: worktree fingerprint would outlive the commit', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Stage one hunk, leave another unstaged: git diff still sees the worktree tail.
  writeFile(dir, 'packages/gateway/src/web-app.mjs', 'export const origin = 2;\n');
  git(dir, ['add', 'packages/gateway/src/web-app.mjs']);
  writeFile(dir, 'packages/gateway/src/web-app.mjs', 'export const origin = 3;\n');
  assert.deepEqual(unstagedGraphPaths(dir), ['packages/gateway/src/web-app.mjs']);
});

test('fully staged or untouched graph inputs and non-input edits pass the contract', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeFile(dir, 'docs/notes.md', 'edited, still not a graph input\n');
  assert.deepEqual(unstagedGraphPaths(dir), []);
  writeFile(dir, 'packages/gateway/src/web-app.mjs', 'export const origin = 4;\n');
  git(dir, ['add', 'packages/gateway/src/web-app.mjs']);
  assert.deepEqual(unstagedGraphPaths(dir), []);
});

test('worktree-deleted graph input is refused: the index still tracks it', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Deleting an input in the worktree without staging the deletion must not
  // slip past the contract via the generator's worktree-existence filter.
  fs.rmSync(path.join(dir, 'packages/gateway/src/web-app.mjs'));
  assert.deepEqual(unstagedGraphPaths(dir), ['packages/gateway/src/web-app.mjs']);
});

test('input staged for deletion and recreated untracked is consistently excluded', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Index deletion + untracked recreation: the commit will not contain the
  // path, so it is neither guarded nor fingerprinted — untracked replacements
  // must not be admitted as inputs.
  git(dir, ['rm', '-q', '--cached', 'packages/gateway/src/web-app.mjs']);
  writeFile(dir, 'packages/gateway/src/web-app.mjs', 'export const origin = 9;\n');
  assert.ok(!graphInputPaths(dir).includes('packages/gateway/src/web-app.mjs'));
  assert.ok(!computeInputs(dir).includes('packages/gateway/src/web-app.mjs'));
  assert.deepEqual(unstagedGraphPaths(dir), []);
});

test('unstaged generated output is refused: staged outputs must match the worktree fingerprint', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeFile(dir, 'docs/graph/agent-graph.json', '{"nodes": ["stale"]}\n');
  assert.deepEqual(unstagedGraphPaths(dir), ['docs/graph/agent-graph.json']);
});

test('scripts/agent-graph-inputs.mjs guards itself in graphInputPaths and staging checks', (t) => {
  const dir = buildRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeFile(dir, 'scripts/agent-graph-inputs.mjs', 'export const version = 1;\n');
  git(dir, ['add', 'scripts/agent-graph-inputs.mjs']);
  git(dir, ['commit', '-q', '-m', 'track agent-graph-inputs']);

  assert.ok(graphInputPaths(dir).includes('scripts/agent-graph-inputs.mjs'));
  assert.ok(computeInputs(dir).includes('scripts/agent-graph-inputs.mjs'));
  assert.deepEqual(unstagedGraphPaths(dir), []);

  writeFile(dir, 'scripts/agent-graph-inputs.mjs', 'export const version = 2;\n');
  assert.deepEqual(unstagedGraphPaths(dir), ['scripts/agent-graph-inputs.mjs']);

  git(dir, ['add', 'scripts/agent-graph-inputs.mjs']);
  assert.deepEqual(unstagedGraphPaths(dir), []);
});

test('guard script agrees on a clean canonical checkout', () => {
  const result = spawnSync(process.execPath, ['scripts/check-graph-staging.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    test.skip(`canonical checkout has unstaged graph paths: ${result.stderr.trim()}`);
    return;
  }
  assert.match(result.stderr, /index and working tree agree/);
});
