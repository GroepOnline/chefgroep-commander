#!/usr/bin/env node
// Local mirror of the `readiness` job's tag-ownership rule
// (scripts/check-release-readiness.sh). CI only runs that job on a main push,
// so the same rule is otherwise invisible until after merge: a version whose
// tag is already cut cannot ship changed product source.
//
// The allowlist below must stay byte-identical in meaning to the `case`
// pattern in scripts/check-release-readiness.sh. tests/ci/release-tag-ownership
// parses the shell block and fails when the two drift apart.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Publication, documentation, evidence and release-script changes may be
// repaired on main without moving the immutable source tag. Repository
// metadata (issue/pull-request templates, ignore rules, the root README)
// likewise never ships in the tagged runtime artifact.
export const RELEASE_METADATA_PATHS = Object.freeze([
  '.github/workflows/release.yml',
  '.github/workflows/release-artifact.yml',
  '.github/workflows/release-publication-probe.yml',
  '.github/scripts/probe-release-publication.mjs',
  '.github/ISSUE_TEMPLATE/*',
  '.github/pull_request_template.md',
  '.gitignore',
  'README.md',
  'STRATEGY.md',
  'deploy/ci-runners/README.md',
  '.compound-engineering/artifacts/*',
  '.devin/*',
  'docs/*',
  'tests/*',
  'wiki/*',
  'scripts/check-release-readiness.sh',
  'scripts/ci/release-tag-ownership.mjs',
  'scripts/publish-release-images.sh',
]);

export function isReleaseMetadataPath(file) {
  return RELEASE_METADATA_PATHS.some((pattern) =>
    pattern.endsWith('/*') ? file.startsWith(pattern.slice(0, -1)) : file === pattern
  );
}

export function productChangesSinceTag(paths) {
  return paths.filter((file) => file && !isReleaseMetadataPath(file));
}

function git(root, args, encoding = 'utf8') {
  return spawnSync('git', ['-C', root, ...args], { encoding });
}

export function evaluate({ root, head = 'HEAD', tag } = {}) {
  const rootDir = root ?? git(process.cwd(), ['rev-parse', '--show-toplevel']).stdout.trim();
  if (!rootDir) return { status: 2, message: 'release tag ownership requires a git checkout' };
  let version;
  try {
    version = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  } catch {
    return { status: 2, message: 'release tag ownership requires a readable package.json version' };
  }
  const tagName = tag ?? `v${version}`;
  const headSha = git(rootDir, ['rev-parse', '--verify', `${head}^{commit}`]).stdout.trim();
  if (!headSha) return { status: 2, message: `release tag ownership cannot resolve ${head}` };
  const tagSha = git(rootDir, ['rev-parse', '--verify', `refs/tags/${tagName}^{commit}`]);
  const tagCommit = tagSha.status === 0 ? tagSha.stdout.trim() : '';
  if (!tagCommit) {
    return {
      status: 0,
      message: `release preflight: ${tagName} is available for a separately authorized release cut`,
    };
  }
  if (tagCommit === headSha) {
    return {
      status: 0,
      message: `release preflight: existing ${tagName} matches ${headSha}; no tag created`,
    };
  }
  const ancestor = git(rootDir, ['merge-base', '--is-ancestor', tagCommit, headSha]);
  if (ancestor.status !== 0) {
    return {
      status: 1,
      message: `${tagName} is not an ancestor of ${headSha}; bump version before cutting`,
    };
  }
  const diff = git(rootDir, ['diff', '--no-renames', '--name-only', '-z', tagCommit, headSha]);
  if (diff.status !== 0) {
    return { status: 2, message: `release tag ownership cannot diff ${tagCommit}..${headSha}` };
  }
  const changed = diff.stdout.split('\0').filter(Boolean);
  const product = productChangesSinceTag(changed);
  if (product.length) {
    return {
      status: 1,
      message:
        `${tagName} belongs to ${tagCommit}; changed product source requires a version bump before cutting: ` +
        product.slice(0, 10).join(', ') +
        (product.length > 10 ? `, +${product.length - 10} more` : ''),
      product,
    };
  }
  return {
    status: 0,
    message: `release preflight: reuse immutable ${tagName} at ${tagCommit}; only publication/docs/tests changed`,
  };
}

export function main(argv = process.argv.slice(2)) {
  const opt = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const result = evaluate({
    root: opt('--root'),
    head: opt('--head') ?? 'HEAD',
    tag: opt('--tag'),
  });
  const stream = result.status === 0 ? process.stdout : process.stderr;
  stream.write(`${result.message}\n`);
  return result.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
