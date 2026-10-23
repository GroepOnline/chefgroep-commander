#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const MAX_FILES = 50,
  MAX_LINES = 2000,
  MAX_COMMITS = 20;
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
    files.length !== n
  )
    throw Error('incomplete PR statistics or file list');
  const lines = additions + deletions;
  if (!Number.isSafeInteger(lines)) throw Error('incomplete PR statistics or file list');
  if (files.some((p) => typeof p !== 'string' || !p) || new Set(files).size !== files.length)
    throw Error('invalid or repeated file paths');
  const big = n > MAX_FILES || lines > MAX_LINES || commits > MAX_COMMITS;
  if (!Array.isArray(pr.labels)) throw Error('missing PR labels');
  const labels = pr.labels.map((l) => (typeof l === 'string' ? l : l?.name));
  const approved =
    labels.includes('ci:oversize-approved') &&
    /^OVERSIZE-JUSTIFICATION:\s*\S.{14,}/m.test(pr.body || '');
  if (big && !approved)
    return {
      lane: 'oversize',
      reason: 'split or approve ' + n + ' files / ' + lines + ' lines / ' + commits + ' commits',
    };
  return {
    lane: files.every(isDocs) ? 'docs' : 'code',
    reason: big ? 'explicit exception' : 'within limits',
  };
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
  if (env.GITHUB_EVENT_NAME === 'push' || env.GITHUB_EVENT_NAME === 'workflow_dispatch')
    verdict = { lane: 'code', reason: 'protected push/manual' };
  else if (env.GITHUB_EVENT_NAME === 'pull_request') {
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY || '') ||
      !/^\d+$/.test(env.PR_NUMBER || '') ||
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
    if (pr.changed_files > 3000) verdict = { lane: 'oversize', reason: 'GitHub API 3000-file cap' };
    else {
      const paths = [];
      for (let page = 1; page <= Math.ceil(pr.changed_files / 100); page++) {
        const pageFiles = await api(base + '/files?per_page=100&page=' + page, env.GITHUB_TOKEN);
        if (!Array.isArray(pageFiles)) throw Error('invalid file page');
        paths.push(...pageFiles.map((f) => f.filename));
      }
      verdict = classify(pr, paths);
    }
  } else throw Error('unsupported event ' + env.GITHUB_EVENT_NAME);
  appendFileSync(env.GITHUB_OUTPUT, 'lane=' + verdict.lane + '\n');
  console.log('ChefGroep PR policy: ' + verdict.lane + ' (' + verdict.reason + ')');
  if (verdict.lane === 'oversize') process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((e) => {
    console.error('PR policy failed closed: ' + e.message);
    process.exitCode = 1;
  });
