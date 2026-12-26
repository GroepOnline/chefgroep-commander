import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkLinearLinkage, classify, classifyPush, isDocs, main } from './pr-policy.mjs';
const pr = (n = 1, add = 8, del = 2, commits = 1, more = {}) => ({
  changed_files: n,
  additions: add,
  deletions: del,
  commits,
  body: '',
  labels: [],
  ...more,
});
test('docs allowlist excludes code, skills and generated indexes', () => {
  for (const f of ['README.md', 'docs/PRODUCT-VISION.md', 'wiki/Guide.md'])
    assert.equal(isDocs(f), true, f);
  for (const f of [
    'chatgpt-skills/x/SKILL.md',
    'docs/graph/agent-graph.md',
    'docs/COMMANDER-DOCS-INDEX.md',
    'wiki/Agent-Graph.md',
    '.github/workflows/ci.yml',
    'package.json',
    'docs/test.py',
    'docs/example.mdx',
  ])
    assert.equal(isDocs(f), false, f);
});
test('docs-only passes without full CI', () =>
  assert.equal(classify(pr(2), ['README.md', 'docs/a.md']).lane, 'docs'));
test('mixed docs plus lockfile requires full CI', () =>
  assert.equal(classify(pr(2), ['README.md', 'package-lock.json']).lane, 'code'));
test('SKILL.md is product code', () =>
  assert.equal(classify(pr(), ['chatgpt-skills/test/SKILL.md']).lane, 'code'));
test('file cap is greater than 50', () => {
  assert.equal(
    classify(
      pr(50),
      Array.from({ length: 50 }, (_, i) => 'src/file-' + i + '.js')
    ).lane,
    'code'
  );
  assert.equal(
    classify(
      pr(51),
      Array.from({ length: 51 }, (_, i) => 'docs/file-' + i + '.md')
    ).lane,
    'oversize'
  );
});
test('changed line cap is greater than 2000', () =>
  assert.equal(classify(pr(1, 2001, 0), ['a.js']).lane, 'oversize'));
test('commit cap is greater than 20', () =>
  assert.equal(classify(pr(1, 1, 0, 21), ['a.js']).lane, 'oversize'));
test('no silent size override', () =>
  assert.equal(
    classify(pr(1, 3000, 0, 1, { labels: [{ name: 'ci:oversize-approved' }] }), ['a.js']).lane,
    'oversize'
  ));
test('explicit label and justification override', () =>
  assert.equal(
    classify(
      pr(1, 3000, 0, 1, {
        labels: [{ name: 'ci:oversize-approved' }],
        body: 'OVERSIZE-JUSTIFICATION: generated dependency update with review',
      }),
      ['a.js']
    ).lane,
    'code'
  ));
test('missing file page fails closed', () =>
  assert.throws(() => classify(pr(2), ['README.md']), /incomplete/));
test('an empty diff admits docs but inconsistent empty-file statistics fail closed', () => {
  assert.equal(classify(pr(0, 0, 0, 1), []).lane, 'docs');
  assert.throws(() => classify(pr(1), []), /missing PR\/file data/);
  assert.throws(() => classify(pr(0, 0, 0, 0), []), /incomplete/);
  for (const [additions, deletions] of [
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    assert.throws(
      () => classify(pr(0, additions, deletions, 1), []),
      /incomplete/,
      `zero files with +${additions}/-${deletions} must fail closed`
    );
  }
});
test('nested skill definitions and generated markdown remain code', () => {
  for (const path of [
    'docs/SKILL.md',
    'docs/foo/SKILL.md',
    'wiki/SKILL.md',
    'docs/generated-index.md',
    'docs/generated/guide.md',
    'wiki/auto-generated/guide.md',
    'docs/index.md',
    'wiki/manifest.md',
    'docs/build/readme.md',
  ])
    assert.equal(isDocs(path), false, path);
});
test('missing, null, fractional, negative and string PR statistics fail closed', () => {
  for (const key of ['changed_files', 'additions', 'deletions', 'commits']) {
    for (const value of [null, undefined, -1, 1.5, '1'])
      assert.throws(
        () => classify({ ...pr(), [key]: value }, ['README.md']),
        /incomplete/,
        key + ':' + value
      );
  }
  assert.throws(() => classify(pr(1, 0, 0, 0), ['README.md']), /incomplete/);
});
test('duplicate file pagination fails closed', () =>
  assert.throws(() => classify(pr(2), ['docs/a.md', 'docs/a.md']), /repeated/));
test('exact changed line and commit limits remain admitted', () => {
  assert.equal(classify(pr(1, 2000, 0, 20), ['README.md']).lane, 'docs');
  assert.equal(classify(pr(1, 2001, 0, 20), ['README.md']).lane, 'oversize');
  assert.equal(classify(pr(1, 2000, 0, 21), ['README.md']).lane, 'oversize');
});
test('an oversize approval requires both a maintainer label and a substantive justification', () => {
  const labeled = { labels: [{ name: 'ci:oversize-approved' }] };
  assert.equal(classify(pr(1, 2001, 0, 1, labeled), ['README.md']).lane, 'oversize');
  assert.equal(
    classify(pr(1, 2001, 0, 1, { ...labeled, body: 'OVERSIZE-JUSTIFICATION: too short' }), [
      'README.md',
    ]).lane,
    'oversize'
  );
  assert.equal(
    classify(
      pr(1, 2001, 0, 1, {
        ...labeled,
        body: 'OVERSIZE-JUSTIFICATION: planned generated update explicitly approved',
      }),
      ['README.md']
    ).lane,
    'docs'
  );
});
test('missing labels fail closed, not implicitly approved', () =>
  assert.throws(() => classify({ ...pr(), labels: null }, ['README.md']), /labels/));

test('PR renames classify both paths without double-counting changed files', () => {
  assert.equal(
    classify(pr(), [
      { filename: 'docs/guide.md', previous_filename: 'src/command.mjs', status: 'renamed' },
    ]).lane,
    'code'
  );
  assert.equal(
    classify(pr(), [
      { filename: 'docs/guide.md', previous_filename: 'wiki/Guide.md', status: 'renamed' },
    ]).lane,
    'docs'
  );
  assert.equal(
    classify(pr(), [
      { filename: 'src/command.mjs', previous_filename: 'docs/guide.md', status: 'renamed' },
    ]).lane,
    'code'
  );
  assert.equal(classify(pr(), [{ filename: 'README.md', status: 'modified' }]).lane, 'docs');
});

test('missing rename source and malformed API file records fail closed', () => {
  for (const previous_filename of [undefined, null, '', 1]) {
    assert.throws(
      () => classify(pr(), [{ filename: 'docs/guide.md', status: 'renamed', previous_filename }]),
      /renamed/
    );
  }
  assert.throws(() => classify(pr(), [{ filename: 'README.md' }]), /file status/);
  assert.throws(
    () =>
      classify(pr(2), [
        { filename: 'README.md', status: 'modified' },
        { filename: 'README.md', status: 'modified' },
      ]),
    /repeated/
  );
});

function gitFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'commander-pr-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=CI fixture',
        '-c',
        'user.email=ci@example.invalid',
        '-C',
        root,
        ...args,
      ],
      { encoding: 'utf8' }
    ).trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet');
  write('README.md', 'Initial guide\n');
  write('src/command.mjs', 'export const command = 1;\n');
  const before = commit();
  return { root, git, write, commit, before };
}

test('an exact docs-only push is admitted to the docs lane', (t) => {
  const fixture = gitFixture(t);
  fixture.write('README.md', 'Updated guide\n');
  fixture.write('docs/file with\nnewline.md', 'Guide\n');
  const after = fixture.commit();
  assert.equal(classifyPush({ ...fixture, after }).lane, 'docs');
});

test('push classification includes all commits in the event range', (t) => {
  const fixture = gitFixture(t);
  fixture.write('src/command.mjs', 'export const command = 2;\n');
  const docsBase = fixture.commit();
  fixture.write('README.md', 'Updated guide\n');
  const after = fixture.commit();
  assert.equal(classifyPush({ ...fixture, before: docsBase, after }).lane, 'docs');
  assert.equal(classifyPush({ ...fixture, after }).lane, 'code');
});

test('a push that renames source into docs still requires full CI', (t) => {
  const fixture = gitFixture(t);
  mkdirSync(join(fixture.root, 'docs'));
  renameSync(join(fixture.root, 'src/command.mjs'), join(fixture.root, 'docs/guide.md'));
  const after = fixture.commit();
  assert.equal(classifyPush({ ...fixture, after }).lane, 'code');
});

test('a docs-to-docs rename remains docs-only but generated evidence is code', (t) => {
  const fixture = gitFixture(t);
  mkdirSync(join(fixture.root, 'docs'));
  renameSync(join(fixture.root, 'README.md'), join(fixture.root, 'docs/guide.md'));
  const renamed = fixture.commit();
  assert.equal(classifyPush({ ...fixture, after: renamed }).lane, 'docs');
  fixture.write('docs/graph/agent-graph.md', 'Generated source graph\n');
  assert.equal(classifyPush({ ...fixture, before: renamed, after: fixture.commit() }).lane, 'code');
});

test('unknown, missing and non-exact push ranges cannot skip full CI', (t) => {
  const fixture = gitFixture(t);
  fixture.write('README.md', 'Updated guide\n');
  const after = fixture.commit();
  for (const before of [undefined, '', '0'.repeat(40), 'f'.repeat(40), 'HEAD^', '--help']) {
    assert.equal(classifyPush({ ...fixture, before, after }).lane, 'code', String(before));
  }
  assert.equal(
    classifyPush({ ...fixture, after: fixture.before }).lane,
    'code',
    'checkout differs from event head'
  );
  assert.equal(
    classifyPush({ ...fixture, after: 'f'.repeat(40) }).lane,
    'code',
    'unknown event head'
  );
  assert.equal(
    classifyPush({ ...fixture, after, root: join(fixture.root, 'missing') }).lane,
    'code',
    'unavailable checkout'
  );
  assert.equal(
    classifyPush({ ...fixture, before: after, after: fixture.before }).lane,
    'code',
    'reversed range'
  );
});

test('main uses the exact push range and manual validation always runs code', async (t) => {
  const fixture = gitFixture(t);
  fixture.write('README.md', 'Updated guide\n');
  const after = fixture.commit();
  const output = join(fixture.root, '.git', 'github-output');
  const env = {
    GITHUB_OUTPUT: output,
    GITHUB_WORKSPACE: fixture.root,
    BASE_SHA: fixture.before,
    HEAD_SHA: after,
  };
  await main({ ...env, GITHUB_EVENT_NAME: 'push' });
  await main({ ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' });
  assert.equal(readFileSync(output, 'utf8'), 'lane=docs\nlane=code\n');
});

test('PR API processing retains previous filenames when classifying renames', async (t) => {
  const fixture = gitFixture(t);
  const output = join(fixture.root, '.git', 'github-output');
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () =>
      url.includes('/files?')
        ? [{ filename: 'docs/guide.md', previous_filename: 'src/command.mjs', status: 'renamed' }]
        : pr(1, 8, 2, 1, { title: 'chore: rename test (1GR-2641)', head: { sha: fixture.before } }),
  }));
  await main({
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REPOSITORY: 'example/repository',
    PR_NUMBER: '1',
    GITHUB_TOKEN: 'fixture-token',
    HEAD_SHA: fixture.before,
  });
  assert.equal(readFileSync(output, 'utf8'), 'lane=code\n');
});

test('PR classification rejects a newer API head before emitting a docs receipt', async (t) => {
  const fixture = gitFixture(t);
  const output = join(fixture.root, '.git', 'github-output');
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => pr(1, 8, 2, 1, { head: { sha: 'f'.repeat(40) } }),
  }));
  await assert.rejects(
    main({
      GITHUB_OUTPUT: output,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REPOSITORY: 'example/repository',
      PR_NUMBER: '1',
      GITHUB_TOKEN: 'fixture-token',
      HEAD_SHA: fixture.before,
    }),
    /PR head differs/
  );
  assert.throws(() => readFileSync(output), { code: 'ENOENT' });
});

test('a PR head or base change during pagination cannot emit a docs receipt', async (t) => {
  const fixture = gitFixture(t);
  const output = join(fixture.root, '.git', 'github-output');
  for (const changed of ['head', 'base']) {
    let reads = 0;
    const mock = t.mock.method(globalThis, 'fetch', async (url) => ({
      ok: true,
      json: async () => {
        if (url.includes('/files?')) return [{ filename: 'README.md', status: 'modified' }];
        reads++;
        return pr(1, 8, 2, 1, {
          head: { sha: reads > 1 && changed === 'head' ? 'f'.repeat(40) : fixture.before },
          base: { sha: reads > 1 && changed === 'base' ? 'e'.repeat(40) : fixture.before },
        });
      },
    }));
    await assert.rejects(
      main({
        GITHUB_OUTPUT: output,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'example/repository',
        PR_NUMBER: '1',
        GITHUB_TOKEN: 'fixture-token',
        HEAD_SHA: fixture.before,
      }),
      /PR changed while classifying/
    );
    assert.throws(() => readFileSync(output), { code: 'ENOENT' });
    mock.mock.restore();
  }
});

test('lockfile diff lines do not trigger oversize on grouped dependency PRs', () => {
  const verdict = classify(pr(2, 1241, 1034, 1), [
    {
      filename: 'integrations/chatgpt-sites-commander/package.json',
      status: 'modified',
      additions: 11,
      deletions: 11,
    },
    {
      filename: 'integrations/chatgpt-sites-commander/package-lock.json',
      status: 'modified',
      additions: 1230,
      deletions: 1023,
    },
  ]);
  assert.equal(verdict.lane, 'code');
});

test('non-lockfile code changes above 2000 lines still fail closed as oversize', () => {
  const verdict = classify(pr(2, 2005, 0, 1), [
    { filename: 'packages/gateway/src/server.mjs', status: 'modified', additions: 2001, deletions: 0 },
    { filename: 'package-lock.json', status: 'modified', additions: 4, deletions: 0 },
  ]);
  assert.equal(verdict.lane, 'oversize');
});

test('renaming a non-lockfile into a lockfile cannot bypass the oversize cap', () => {
  const verdict = classify(pr(1, 2005, 0, 1), [
    {
      filename: 'package-lock.json',
      previous_filename: 'packages/gateway/src/server.mjs',
      status: 'renamed',
      additions: 2005,
      deletions: 0,
    },
  ]);
  assert.equal(verdict.lane, 'oversize');
  assert.match(verdict.reason, /2005 lines/);
});

test('oversize reason reports reviewLines instead of raw lockfile lines', () => {
  const verdict = classify(pr(2, 3500, 0, 1), [
    { filename: 'packages/gateway/src/server.mjs', status: 'modified', additions: 2001, deletions: 0 },
    { filename: 'package-lock.json', status: 'modified', additions: 1499, deletions: 0 },
  ]);
  assert.equal(verdict.lane, 'oversize');
  assert.match(verdict.reason, /2001 lines/);
});

test('Linear linkage accepts valid 1GR-* references in title, branch, or body (case-insensitive)', () => {
  assert.deepEqual(
    checkLinearLinkage({ title: 'feat: add policy (1GR-2641)', head: { ref: 'main' }, body: '', labels: [] }),
    { ok: true, status: 'linked', issue: '1GR-2641', source: 'title', reason: 'linked to 1GR-2641 (title)' }
  );
  assert.deepEqual(
    checkLinearLinkage({ title: 'feat: add policy (1gr-2641)', head: { ref: 'main' }, body: '', labels: [] }),
    { ok: true, status: 'linked', issue: '1GR-2641', source: 'title', reason: 'linked to 1GR-2641 (title)' }
  );
  assert.deepEqual(
    checkLinearLinkage({ title: 'feat: add policy', head: { ref: 'stitch/1gr-42-hygiene' }, body: '', labels: [] }),
    { ok: true, status: 'linked', issue: '1GR-42', source: 'branch', reason: 'linked to 1GR-42 (branch)' }
  );
  assert.deepEqual(
    checkLinearLinkage({ title: 'feat: add policy', head: { ref: 'chore/update' }, body: 'Fixes 1GR-99', labels: [] }),
    { ok: true, status: 'linked', issue: '1GR-99', source: 'body', reason: 'linked to 1GR-99 (body)' }
  );
  assert.deepEqual(
    checkLinearLinkage({ title: 'feat: add policy', head: { ref: 'chore/update' }, body: 'Fixes 1gr-105', labels: [] }),
    { ok: true, status: 'linked', issue: '1GR-105', source: 'body', reason: 'linked to 1GR-105 (body)' }
  );
});

test('Linear linkage accepts allowlisted bots and labeled LINEAR-EXEMPT chores', () => {
  for (const login of ['dependabot[bot]', 'renovate[bot]']) {
    const res = checkLinearLinkage({ title: 'chore(deps): bump', head: { ref: 'deps/bump' }, body: '', labels: [], user: { login } });
    assert.equal(res.ok, true, login);
    assert.equal(res.status, 'exempt', login);
  }
  const exempt = checkLinearLinkage({
    title: 'chore: fix typo',
    head: { ref: 'chore/typo' },
    body: 'LINEAR-EXEMPT: routine docs typo fix\r\n',
    labels: [{ name: 'ci:no-linear-issue' }],
  });
  assert.equal(exempt.ok, true);
  assert.equal(exempt.status, 'exempt');
});

test('Linear linkage rejects unlinked PRs, retired prefixes, zero IDs, HTML comments, and half-exemptions', () => {
  const cases = [
    { title: 'chore: unlinked', head: { ref: 'chore/unlinked' }, body: '', labels: [] },
    { title: 'fix: retired CHEF-123 and CHE-161', head: { ref: 'fix/chef-123' }, body: 'Fixes CHEF-99', labels: [] },
    { title: 'fix: invalid 1GR-0 and 1GR-012', head: { ref: 'fix/1gr-0' }, body: '1GR-00', labels: [] },
    { title: 'chore: template comment only', head: { ref: 'chore/x' }, body: '<!-- example 1GR-716 -->', labels: [] },
    { title: 'chore: unterminated comment only', head: { ref: 'chore/x' }, body: '<!-- example 1GR-716', labels: [] },
    { title: 'chore: label only', head: { ref: 'chore/x' }, body: '', labels: [{ name: 'ci:no-linear-issue' }] },
    { title: 'chore: body only', head: { ref: 'chore/x' }, body: 'LINEAR-EXEMPT: routine maintenance', labels: [] },
    { title: 'chore: short reason', head: { ref: 'chore/x' }, body: 'LINEAR-EXEMPT: x', labels: [{ name: 'ci:no-linear-issue' }] },
  ];
  for (const fixture of cases) {
    const res = checkLinearLinkage(fixture);
    assert.equal(res.ok, false, fixture.title);
    assert.match(res.reason, /1GR-123/);
    assert.match(res.reason, /ci:no-linear-issue/);
    assert.match(res.reason, /LINEAR-EXEMPT:/);
  }
});

test('main fails closed on unlinked non-exempt PR while preserving lane output', async (t) => {
  const fixture = gitFixture(t);
  const output = join(fixture.root, '.git', 'github-output');
  const previous = process.exitCode;
  t.after(() => {
    process.exitCode = previous;
  });
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () =>
      url.includes('/files?')
        ? [{ filename: 'README.md', status: 'modified' }]
        : pr(1, 8, 2, 1, { title: 'docs: unlinked update', head: { sha: fixture.before, ref: 'docs/unlinked' } }),
  }));
  process.exitCode = 0;
  await main({
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REPOSITORY: 'example/repository',
    PR_NUMBER: '1',
    GITHUB_TOKEN: 'fixture-token',
    HEAD_SHA: fixture.before,
  });
  assert.equal(readFileSync(output, 'utf8'), 'lane=docs\n');
  assert.equal(process.exitCode, 1);
});
