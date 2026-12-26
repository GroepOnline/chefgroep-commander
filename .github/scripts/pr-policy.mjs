#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const MAX_FILES = 50,
  MAX_LINES = 2000,
  MAX_COMMITS = 20;
const LINEAR_ID_RE = /\b1GR-[1-9][0-9]*\b/;
const LINEAR_BRANCH_RE = /\b1GR-[1-9][0-9]*\b/i;
const LINEAR_EXEMPT_RE = /^LINEAR-EXEMPT:[ \t]*\S[^\r\n]{3,}\S[ \t]*\r?$/m;
const HTML_COMMENT_RE = /<!-{2}[\s\S]*?(?:-{2}>|$)/g;
const EXEMPT_BOT_ACTORS = new Set(['dependabot[bot]', 'renovate[bot]']);

export function checkLinearLinkage(pr) {
  if (!pr || typeof pr !== 'object') throw Error('missing PR data for Linear check');
  const actor = pr.user?.login;
  if (typeof actor === 'string' && EXEMPT_BOT_ACTORS.has(actor)) {
    return { ok: true, status: 'exempt', reason: 'exempt bot actor: ' + actor };
  }
  const title = typeof pr.title === 'string' ? pr.title : '';
  const branch = typeof pr.head?.ref === 'string' ? pr.head.ref : '';
  const body = (typeof pr.body === 'string' ? pr.body : '').replace(HTML_COMMENT_RE, '');

  const titleMatch = title.match(LINEAR_ID_RE);
  if (titleMatch) {
    return {
      ok: true,
      status: 'linked',
      issue: titleMatch[0],
      source: 'title',
      reason: 'linked to ' + titleMatch[0] + ' (title)',
    };
  }
  const branchMatch = branch.match(LINEAR_BRANCH_RE);
  if (branchMatch) {
    const issue = branchMatch[0].toUpperCase();
    return {
      ok: true,
      status: 'linked',
      issue,
      source: 'branch',
      reason: 'linked to ' + issue + ' (branch)',
    };
  }
  const bodyMatch = body.match(LINEAR_ID_RE);
  if (bodyMatch) {
    return {
      ok: true,
      status: 'linked',
      issue: bodyMatch[0],
      source: 'body',
      reason: 'linked to ' + bodyMatch[0] + ' (body)',
    };
  }
  const labels = Array.isArray(pr.labels)
    ? pr.labels.map((l) => (typeof l === 'string' ? l : l?.name))
    : [];
  if (labels.includes('ci:no-linear-issue') && LINEAR_EXEMPT_RE.test(body)) {
    return { ok: true, status: 'exempt', reason: 'exempt via ci:no-linear-issue + LINEAR-EXEMPT' };
  }
  return {
    ok: false,
    status: 'missing',
    reason:
      'Missing Linear issue reference (expected 1GR-123 in PR title, branch name, or body; or apply label ci:no-linear-issue with a LINEAR-EXEMPT: <reason> line in the PR body)',
  };
}
export function isLockfile(p) {
  return typeof p === 'string' && /(^|\/)(package-lock\.json|Cargo\.lock)$/.test(p);
}
export function isDocs(p) {
  if (typeof p !== 'string' || !p) return false;
  const name = p.split('/').at(-1);
  // Markdown can be executable product configuration or generated evidence.
  if (/^SKILL\.md$/i.test(name)) return false;
  if (/(^|\/)(?:_?generated|auto-?generated|dist|build|out)(?:\/|$)/i.test(p)) return false;
  if (/(^|[-_.])generated(?:[-_.]|$)/i.test(name)) return false;
  if (/^(?:index|manifest|inventory)\.md$/i.test(name)) return false;
  if (
    /^(README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|LICENSE)(\.[a-z0-9_-]+)?\.md$/i.test(
      p
    )
  )
    return true;
  if (
    /^docs\/graph\//i.test(p) ||
    /^docs\/COMMANDER-DOCS-INDEX\.md$/i.test(p) ||
    /^wiki\/(Agent-Graph|Code-Graph)\.md$/i.test(p)
  )
    return false;
  return /^(docs|wiki)\/([^/]+\/)*[^/]+\.md$/i.test(p);
}
export function classify(pr, files) {
  if (!pr || !Array.isArray(files) || (files.length === 0 && pr.changed_files > 0))
    throw Error('missing PR/file data');
  const n = pr.changed_files,
    additions = pr.additions,
    deletions = pr.deletions,
    commits = pr.commits;
  if (
    ![n, additions, deletions, commits].every(Number.isSafeInteger) ||
    n < 0 ||
    additions < 0 ||
    deletions < 0 ||
    commits < 1 ||
    files.length !== n ||
    (n === 0 && (additions !== 0 || deletions !== 0))
  )
    throw Error('incomplete PR statistics or file list');
  const lines = additions + deletions;
  if (!Number.isSafeInteger(lines)) throw Error('incomplete PR statistics or file list');
  const names = files.map((file) => (typeof file === 'string' ? file : file?.filename));
  if (names.some((p) => typeof p !== 'string' || !p) || new Set(names).size !== names.length)
    throw Error('invalid or repeated file paths');
  const paths = [...names];
  for (const file of files) {
    if (typeof file === 'string') continue;
    if (
      !file ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
        file.status
      )
    )
      throw Error('incomplete file status');
    if (
      (file.status === 'renamed' || file.status === 'copied') &&
      (typeof file.previous_filename !== 'string' || !file.previous_filename)
    )
      throw Error('incomplete renamed file data');
    if (file.previous_filename !== undefined) {
      if (typeof file.previous_filename !== 'string' || !file.previous_filename)
        throw Error('invalid previous file path');
      // Moving executable source into docs still removes product code.
      paths.push(file.previous_filename);
    }
  }
  const hasPerFileCounts =
    files.length > 0 &&
    files.every(
      (f) =>
        f &&
        typeof f === 'object' &&
        Number.isSafeInteger(f.additions) &&
        f.additions >= 0 &&
        Number.isSafeInteger(f.deletions) &&
        f.deletions >= 0
    ) &&
    files.reduce((sum, f) => sum + f.additions + f.deletions, 0) === lines;
  const reviewLines = hasPerFileCounts
    ? files.reduce(
        (sum, f) => (isLockfile(f.filename) && (!f.previous_filename || isLockfile(f.previous_filename)) ? sum : sum + f.additions + f.deletions),
        0
      )
    : lines;
  const big = n > MAX_FILES || reviewLines > MAX_LINES || commits > MAX_COMMITS;
  if (!Array.isArray(pr.labels)) throw Error('missing PR labels');
  const labels = pr.labels.map((l) => (typeof l === 'string' ? l : l?.name));
  const approved =
    labels.includes('ci:oversize-approved') &&
    /^OVERSIZE-JUSTIFICATION:\s*\S.{14,}/m.test(pr.body || '');
  if (big && !approved)
    return {
      lane: 'oversize',
      reason: 'split or approve ' + n + ' files / ' + reviewLines + ' lines / ' + commits + ' commits',
    };
  return {
    lane: paths.every(isDocs) ? 'docs' : 'code',
    reason: big ? 'explicit exception' : 'within limits',
  };
}

export function classifyPush({ before, after, root = process.cwd() } = {}) {
  const unknown = { lane: 'code', reason: 'unverified push range' };
  // Never guess HEAD^: one push may contain multiple commits, a new ref has
  // no before commit, and a shallow checkout may omit the exact event range.
  if (
    ![before, after].every(
      (sha) => typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha) && !/^0{40}$/.test(sha)
    )
  )
    return unknown;
  const git = (args) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.status !== 0 || head.stdout.trim() !== after.toLowerCase()) return unknown;
  if (git(['merge-base', '--is-ancestor', before, after]).status !== 0) return unknown;
  // NUL delimiters retain unusual filenames; --no-renames includes both
  // sides of a move, so source -> docs cannot masquerade as a docs-only push.
  const diff = git([
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--name-only',
    '-z',
    before,
    after,
    '--',
  ]);
  if (diff.status !== 0 || (diff.stdout && !diff.stdout.endsWith('\0'))) return unknown;
  const paths = diff.stdout ? diff.stdout.slice(0, -1).split('\0') : [];
  return { lane: paths.every(isDocs) ? 'docs' : 'code', reason: 'verified push range' };
}
async function api(url, token) {
  const r = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!r.ok) throw Error('GitHub API ' + r.status + ' at ' + new URL(url).pathname);
  return r.json();
}
export async function main(env = process.env) {
  if (!env.GITHUB_OUTPUT) throw Error('missing GITHUB_OUTPUT');
  let verdict;
  let linear = null;
  if (env.GITHUB_EVENT_NAME === 'push')
    verdict = classifyPush({
      before: env.BASE_SHA,
      after: env.HEAD_SHA,
      root: env.GITHUB_WORKSPACE || process.cwd(),
    });
  else if (env.GITHUB_EVENT_NAME === 'workflow_dispatch')
    verdict = { lane: 'code', reason: 'manual validation' };
  else if (env.GITHUB_EVENT_NAME === 'pull_request') {
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY || '') ||
      !/^\d+$/.test(env.PR_NUMBER || '') ||
      !/^[a-f0-9]{40}$/.test(env.HEAD_SHA || '') ||
      !env.GITHUB_TOKEN
    )
      throw Error('invalid read-only API input');
    const base =
      (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '') +
      '/repos/' +
      env.GITHUB_REPOSITORY +
      '/pulls/' +
      env.PR_NUMBER;
    const pr = await api(base, env.GITHUB_TOKEN);
    if (pr.head?.sha !== env.HEAD_SHA) throw Error('PR head differs from the event head');
    if (pr.changed_files > 3000) {
      verdict = { lane: 'oversize', reason: 'GitHub API 3000-file cap' };
      linear = checkLinearLinkage(pr);
    } else {
      const paths = [];
      for (let page = 1; page <= Math.ceil(pr.changed_files / 100); page++) {
        const pageFiles = await api(base + '/files?per_page=100&page=' + page, env.GITHUB_TOKEN);
        if (!Array.isArray(pageFiles)) throw Error('invalid file page');
        paths.push(
          ...pageFiles.map((f) => ({
            filename: f?.filename,
            status: f?.status,
            previous_filename: f?.previous_filename,
            additions: f?.additions,
            deletions: f?.deletions,
          }))
        );
      }
      verdict = classify(pr, paths);
      // Pagination addresses a mutable PR, not an immutable commit. Refuse a
      // verdict if a new revision or base change arrived while reading files.
      const current = await api(base, env.GITHUB_TOKEN);
      if (current.head?.sha !== env.HEAD_SHA || current.base?.sha !== pr.base?.sha)
        throw Error('PR changed while classifying files');
      linear = checkLinearLinkage(current);
    }
  } else throw Error('unsupported event ' + env.GITHUB_EVENT_NAME);
  appendFileSync(env.GITHUB_OUTPUT, 'lane=' + verdict.lane + '\n');
  console.log('ChefGroep PR policy: ' + verdict.lane + ' (' + verdict.reason + ')');
  if (linear) {
    if (linear.ok) console.log('ChefGroep Linear linkage: ' + linear.status + ' (' + linear.reason + ')');
    else console.error('ChefGroep Linear linkage failed: ' + linear.reason);
  }
  if (verdict.lane === 'oversize' || (linear && !linear.ok)) process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((e) => {
    console.error('PR policy failed closed: ' + e.message);
    process.exitCode = 1;
  });
