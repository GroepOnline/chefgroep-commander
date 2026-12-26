#!/usr/bin/env node
// Content latch for integration operations.
//
// A merge or rebase must not silently drop changes that the branch already
// carried. Tests cannot see this class: the suite stays green when a merge
// resolution takes the other side or a rebase flattens a merge commit.
//
// Two shapes are checked:
//   rewrite (rebase/amend): HEAD no longer contains `pre` in its history.
//     FAIL when a path changed by `pre` (vs the merge base) is changed again
//     and ends up identical to the merge base.
//   merge: `pre` is the first parent and HEAD has a second parent.
//     FAIL when a path changed by `pre` (vs its old base) is now byte-identical
//     to the second parent: our side contributed nothing.
//     A third state (both sides changed) is reported as a warning for review.
//
// Default `pre` is the upstream branch of `--head` (when `--head` is `HEAD` or
// a local branch name). A first push or raw commit SHA without `--pre` has no
// upstream and the check is a no-op after validating `--head` resolves.
import { execFileSync } from 'node:child_process';

const USAGE =
  'usage: check-merge-integrity.mjs [--pre <ref>] [--head <ref>] [--allow <path>]... [--strict]';

const args = process.argv.slice(2);
const allow = new Set();
let pre = null;
let headRef = 'HEAD';
let explicitPre = false;
let strict = false;

function requireValue(flag, index) {
  if (index >= args.length || !args[index]) {
    console.error(`merge-integrity: ${flag} requires a value`);
    process.exit(2);
  }
  return args[index];
}

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--pre') {
    explicitPre = true;
    pre = requireValue('--pre', ++i);
  } else if (args[i] === '--head') headRef = requireValue('--head', ++i);
  else if (args[i] === '--allow') allow.add(requireValue('--allow', ++i));
  else if (args[i] === '--strict') strict = true;
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log(USAGE);
    process.exit(0);
  } else {
    console.error(`check-merge-integrity: unknown argument ${args[i]}`);
    process.exit(2);
  }
}

let repoRoot = '';
try {
  repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
} catch {
  repoRoot = '';
}
if (!repoRoot) {
  console.error('merge-integrity: not inside a Git work tree');
  process.exit(2);
}

function git(argv) {
  return execFileSync('git', argv, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gitOk(argv) {
  try {
    git(argv);
    return true;
  } catch {
    return false;
  }
}

function resolve(ref) {
  try {
    return git(['rev-parse', '--verify', `${ref}^{commit}`]);
  } catch {
    return null;
  }
}

function branch() {
  try {
    return git(['symbolic-ref', '--short', 'HEAD']);
  } catch {
    return null;
  }
}

function localBranchName(ref) {
  if (ref === 'HEAD') return branch();
  if (ref.startsWith('refs/heads/')) {
    return gitOk(['show-ref', '--verify', '--quiet', ref]) ? ref.slice('refs/heads/'.length) : null;
  }
  return gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${ref}`]) ? ref : null;
}

const head = resolve(headRef);
if (!head) {
  console.error(`merge-integrity: ${headRef} does not resolve`);
  process.exit(2);
}

if (!explicitPre) {
  const name = localBranchName(headRef);
  // Prefer the remote-tracking ref: a `push -u HEAD:refs/heads/x` can leave
  // `@{upstream}` pointing at a local ref, which would silently skip the check.
  if (name && resolve(`refs/remotes/origin/${name}`)) pre = `refs/remotes/origin/${name}`;
  else if (name && resolve(`${name}@{upstream}`)) pre = `${name}@{upstream}`;
  else if (headRef === 'HEAD' && resolve('@{upstream}')) pre = '@{upstream}';
}

const preOid = pre ? resolve(pre) : null;
if (!preOid) {
  if (explicitPre) {
    console.error(`merge-integrity: --pre ref ${pre || '(missing)'} does not resolve`);
    process.exit(2);
  }
  console.log('merge-integrity: no upstream to compare against; nothing to check');
  process.exit(0);
}

if (head === preOid) {
  console.log('merge-integrity: nothing to push; nothing to check');
  process.exit(0);
}

const isAncestor = (a, b) => gitOk(['merge-base', '--is-ancestor', a, b]);
const parents = git(['rev-list', '--parents', '-n', '1', head]).split(' ').slice(1);

function changedPaths(from, to) {
  return git(['diff', '--name-only', '--no-renames', from, to]).split('\n').filter(Boolean);
}

function sameAs(ref, path) {
  return gitOk(['diff', '--quiet', ref, head, '--', path]);
}

const fail = [];
const warn = [];

if (parents.length > 1 && isAncestor(preOid, head)) {
  // Merge: compare what the branch already carried with the merged-in side.
  const theirs = parents[1];
  const base = git(['merge-base', preOid, theirs]);
  for (const path of changedPaths(base, preOid)) {
    if (allow.has(path)) continue;
    if (sameAs(preOid, path)) continue; // preserved as-is
    if (sameAs(theirs, path))
      fail.push(path); // entirely replaced by theirs
    else warn.push(path); // combined third state
  }
  console.log(`merge-integrity: merge ${preOid.slice(0, 8)} <- ${theirs.slice(0, 8)}`);
} else {
  // Rewrite: `pre` is no longer in HEAD's history.
  const base = git(['merge-base', preOid, head]);
  const ours = new Set(changedPaths(base, preOid));
  const post = new Set(changedPaths(preOid, head));
  const basePost = new Set(changedPaths(base, head));
  for (const path of ours) {
    if (allow.has(path)) continue;
    if (!post.has(path)) continue; // untouched by the rewrite
    if (!basePost.has(path))
      fail.push(path); // reverted to the base
    else warn.push(path); // rewrite changed it to a third state
  }
  console.log(`merge-integrity: rewrite ${preOid.slice(0, 8)} -> ${head.slice(0, 8)}`);
}

for (const path of warn)
  console.error(`merge-integrity: review ${path} (changed to a third state)`);
for (const path of fail) console.error(`merge-integrity: LOST ${path} (branch change was dropped)`);

if (fail.length) {
  console.error(
    `merge-integrity: ${fail.length} path(s) lost; restore them or re-run with --allow <path> after review`
  );
  process.exit(1);
}
if (strict && warn.length) {
  console.error(`merge-integrity: ${warn.length} path(s) need review (--strict)`);
  process.exit(1);
}
console.log('merge-integrity: ok');
