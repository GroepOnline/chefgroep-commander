#!/usr/bin/env node
// Fail-closed staging contract for the generated agent/code graph.
// The generator fingerprints working-tree contents of index-listed inputs, so
// a partially staged input produces outputs describing source that is not in
// the commit; --check on a clean checkout then reports GRAPH_DRIFT. Refuse to
// commit generated outputs while any guarded path differs between index and
// working tree. The reverse direction is also covered: staged outputs always
// come from the same tree as the staged inputs.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { graphInputPaths, GRAPH_OUTPUTS } from './agent-graph-inputs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function unstagedGraphPaths(root, gitFn) {
  const run =
    gitFn ?? ((args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }));
  const diff = run(['diff', '--name-only', '-z']);
  if (diff.status !== 0) {
    throw new Error(`git diff --name-only failed: ${diff.stderr || 'unknown git error'}`);
  }
  const changed = diff.stdout.split('\0').filter(Boolean);
  const guarded = new Set([...graphInputPaths(root), ...GRAPH_OUTPUTS]);
  return changed.filter((p) => guarded.has(p)).sort();
}

function main() {
  try {
    const blocked = unstagedGraphPaths(ROOT);
    if (blocked.length) {
      process.stderr.write(
        `graph staging contract: ${blocked.length} tracked file(s) differ between index and working tree:\n` +
          blocked.map((p) => `  ${p}\n`).join('') +
          'Generated outputs would describe unstaged content. Stage or stash these changes, then retry the commit.\n'
      );
      return 1;
    }
    process.stderr.write(
      'graph staging contract: index and working tree agree on graph inputs and outputs\n'
    );
    return 0;
  } catch (error) {
    process.stderr.write(`graph staging contract failed closed: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
