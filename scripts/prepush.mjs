#!/usr/bin/env node
// Local pre-push entrypoint delegating to the shared fail-closed ci-local gate
// (scripts/ci-local.mjs). There is no skip flag by design: fix the environment
// or the code, do not bypass the check. Existing tests are run, never modified.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  buildChecks as buildCiLocalChecks,
  jqSatisfies,
  nodeSatisfies,
  parseJqVersion,
  parsePushLine,
  runCiLocal,
  testEnv,
} from './ci-local.mjs';

export { jqSatisfies, nodeSatisfies, parseJqVersion, parsePushLine, testEnv };

const TEST_FILE = /^tests\/[A-Za-z0-9_./-]+\.test\.mjs$/;

// Packages without their own tests/ directory must use their verified shared
// test suites. Anything without a known executable-code coverage map runs the
// full suite rather than silently reporting a successful zero-test pre-push.
const PACKAGE_TEST_DIRS = Object.freeze({
  computer: ['tests/targets'],
  'mcp-cloudflare': ['tests/ingress'],
  'ingress-openai-tunnel': ['tests/ingress'],
  'execution-workspace': ['tests/execution'],
  'operator-web': ['tests/browser', 'tests/gateway'],
});

export function focusedTests(changed, exists = existsSync, list = (d) => readdirSync(d)) {
  const found = new Set();
  const addDir = (dir) => {
    if (!exists(dir)) return false;
    const tests = list(dir).filter((name) => name.endsWith('.test.mjs'));
    for (const name of tests) found.add(dir + '/' + name);
    return tests.length > 0;
  };
  for (const file of changed) {
    // local-verify accepts only tests/... paths; standalone script tests need npm test.
    if (/^scripts\/ci\/[^/]+\.test\.mjs$/.test(file)) return null;
    // Manifests can change the runtime of any suite; no safe focused mapping.
    if (['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc'].includes(file)) {
      return null;
    }
    if (TEST_FILE.test(file)) {
      if (file.split('/').includes('..')) continue;
      if (!exists(file)) return null;
      found.add(file);
      continue;
    }
    const pkg = /^packages\/([^/]+)\//.exec(file);
    if (pkg) {
      const dirs = PACKAGE_TEST_DIRS[pkg[1]] || ['tests/' + pkg[1]];
      if (!dirs.every(addDir)) return null;
      continue;
    }
    if (
      file.startsWith('scripts/ci/') ||
      file.startsWith('.husky/') ||
      /^scripts\/(prepush|local-verify|ci-local)\.mjs$/.test(file)
    ) {
      if (!addDir('tests/ci')) return null;
      continue;
    }
    if (file.startsWith('deploy/')) {
      if (!addDir('tests/deploy')) return null;
      continue;
    }
    // docs/WORKSPACE.md is enforced by scripts/workspace-contract.test.cjs,
    // which runs in the full npm test suite rather than local-verify.
    if (file === 'docs/WORKSPACE.md') return null;
    // Only explicitly documentation-only changes can skip Node tests.
    // Workflow YAML, shell/Rust sources, config and unrecognised paths can
    // change CI or runtime behaviour; they must fail closed to the full suite.
    if (/^(?:docs|wiki|droid-wiki)\//.test(file) || /\.mdx?$/.test(file) || file === 'LICENSE')
      continue;
    return null;
  }
  return [...found].sort();
}

function git(args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

// Returns null when no main ref is resolvable: callers must not treat an
// undeterminable scope as an empty scope (that would silently skip tests).
export function changedFiles(gitFn = git) {
  for (const base of ['origin/main', 'main']) {
    const mb = gitFn(['merge-base', 'HEAD', base]);
    if (mb.status !== 0) continue;
    const diff = gitFn(['diff', '--name-only', '--cached', mb.stdout.trim()]);
    if (diff.status === 0) return diff.stdout.split('\n').filter(Boolean);
  }
  return null;
}

// jq >=1.7 is only needed when the run can execute a tests/ci file: on
// --all, on a widened (null) scope, or when the focused set includes one.
export function jqRequired(all, tests) {
  return Boolean(all || tests === null || tests.some((t) => t.startsWith('tests/ci/')));
}

export function buildChecks({ remotePre = null } = {}) {
  return buildCiLocalChecks('prepush', { remotePre });
}

export function main(argv = process.argv.slice(2)) {
  return runCiLocal({ profile: 'prepush', argv });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
