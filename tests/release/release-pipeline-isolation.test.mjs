import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const WORKFLOW_PATH = '.github/workflows/release-artifact.yml';
const workflowText = fs.readFileSync(WORKFLOW_PATH, 'utf8');
const workflowDoc = parse(workflowText);

function getGithubScript(jobName, stepName) {
  const job = workflowDoc.jobs?.[jobName];
  assert.ok(job, `missing job ${jobName}`);
  const step = job.steps.find((s) => s.name === stepName);
  assert.ok(step, `missing step ${stepName} in job ${jobName}`);
  assert.ok(step.with?.script, `missing script in ${jobName}/${stepName}`);
  return step.with.script;
}

async function runGithubScript(script, { github, context, core, env, cwd }) {
  const savedCwd = process.cwd();
  const savedEnv = {};
  for (const [k, v] of Object.entries(env || {})) {
    savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const AsyncFunction = Object.getPrototypeOf(async function emptyAsync() {
    return undefined;
  }).constructor;
  const fn = new AsyncFunction('github', 'context', 'core', 'require', script);
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  if (cwd) process.chdir(cwd);
  try {
    await fn(github, context, core, req);
  } finally {
    if (cwd) process.chdir(savedCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('release-artifact.yml splits publish into sequential least-privilege stage, attest, and publish jobs', () => {
  const { stage, attest, publish } = workflowDoc.jobs;
  assert.ok(stage && attest && publish, 'stage, attest, and publish jobs must all exist');

  assert.equal(stage.needs, 'build');
  assert.deepEqual(stage.permissions, { contents: 'write', packages: 'write' });
  assert.ok(
    stage.steps.some((s) => String(s.uses || '').startsWith('actions/checkout@')),
    'stage checks out verified source'
  );

  assert.equal(attest.needs, 'stage');
  assert.deepEqual(attest.permissions, {
    contents: 'read',
    packages: 'write',
    'id-token': 'write',
    attestations: 'write',
  });
  assert.equal(
    attest.steps.some((s) => String(s.uses || '').startsWith('actions/checkout@')),
    false,
    'attest must never check out repository code'
  );

  assert.deepEqual(publish.needs, ['stage', 'attest']);
  assert.deepEqual(publish.permissions, { contents: 'write' });
  assert.equal(
    publish.steps.some((s) => String(s.uses || '').startsWith('actions/checkout@')),
    false,
    'publish must never check out repository code'
  );

  // Zero jobs may combine actions/checkout with id-token: write or attestations: write.
  for (const [jobId, job] of Object.entries(workflowDoc.jobs)) {
    const perms = job.permissions || {};
    const hasCheckout = (job.steps || []).some((s) =>
      String(s.uses || '').startsWith('actions/checkout@')
    );
    if (hasCheckout) {
      assert.notEqual(perms['id-token'], 'write', `${jobId} combines checkout with id-token:write`);
      assert.notEqual(
        perms.attestations,
        'write',
        `${jobId} combines checkout with attestations:write`
      );
    }
  }
});

test('stage draft reuse creates once, retries idempotently, and fails closed on drift or published releases', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-stage-draft-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });

  const tag = 'v0.3.11';
  const sourceSha = '1'.repeat(40);
  const mainSha = '2'.repeat(40);
  const tarballBytes = Buffer.from('deterministic-tarball-payload');
  const metaBytes = Buffer.from('{"image":"ghcr.io/groeponline/chefgroep-commander"}\n');
  const tarballName = 'chefgroep-commander-0.3.11-x86_64-unknown-linux-gnu.tar.gz';
  const metaName = 'release-image.json';
  fs.writeFileSync(path.join(root, 'dist', tarballName), tarballBytes);
  fs.writeFileSync(path.join(root, 'dist', metaName), metaBytes);
  fs.writeFileSync(
    path.join(root, 'dist/staged-assets.json'),
    JSON.stringify([`dist/${tarballName}`, `dist/${metaName}`])
  );
  fs.writeFileSync(path.join(root, 'dist/release-notes.md'), 'Release notes\n');

  const sha256 = (buf) => 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
  const tarballDigest = sha256(tarballBytes);
  const metaDigest = sha256(metaBytes);

  const stageScript = getGithubScript('stage', 'Stage draft GitHub Release');
  const baseContext = {
    repo: { owner: 'GroepOnline', repo: 'chefgroep-commander' },
    sha: mainSha,
  };
  const baseEnv = {
    TAG: tag,
    SOURCE_SHA: sourceSha,
    MAIN_SHA: mainSha,
    RUNNER_TEMP: path.resolve('scripts/ci'),
  };

  function makeHarness(initialReleases = [], initialAssets = []) {
    const releases = structuredClone(initialReleases);
    const assets = structuredClone(initialAssets);
    const calls = { createRelease: 0, uploadReleaseAsset: [] };
    const outputs = {};
    const repos = {
      getCommit: async () => ({ data: { sha: sourceSha } }),
      listReleases: async () => releases,
      createRelease: async (params) => {
        calls.createRelease += 1;
        const created = {
          id: 42,
          draft: params.draft,
          prerelease: false,
          tag_name: params.tag_name,
          name: params.name,
          target_commitish: params.target_commitish,
          author: { login: 'github-actions[bot]' },
        };
        releases.push(created);
        return { data: created };
      },
      listReleaseAssets: async () => assets,
      uploadReleaseAsset: async ({ name, data }) => {
        calls.uploadReleaseAsset.push(name);
        assets.push({
          id: assets.length + 100,
          name,
          state: 'uploaded',
          digest: sha256(data),
          size: data.length,
        });
      },
    };
    const github = {
      rest: { repos },
      paginate: async (fn, params) => fn(params),
    };
    const core = {
      setOutput: (k, v) => {
        outputs[k] = v;
      },
      info: () => undefined,
    };
    return { github, core, calls, outputs };
  }

  // 1. Fresh run creates one draft and uploads both assets.
  const fresh = makeHarness();
  await runGithubScript(stageScript, {
    github: fresh.github,
    context: baseContext,
    core: fresh.core,
    env: baseEnv,
    cwd: root,
  });
  assert.equal(fresh.calls.createRelease, 1);
  assert.deepEqual(fresh.calls.uploadReleaseAsset.sort(), [tarballName, metaName].sort());
  assert.equal(fresh.outputs.release_id, '42');
  assert.equal(fresh.outputs.was_draft, 'true');

  // 2. Retry reuses existing bot draft and uploads only missing asset.
  const existingDraft = {
    id: 77,
    draft: true,
    prerelease: false,
    tag_name: tag,
    name: `ChefGroep Commander ${tag}`,
    target_commitish: sourceSha,
    author: { login: 'github-actions[bot]' },
  };
  const retry = makeHarness(
    [existingDraft],
    [
      {
        id: 101,
        name: tarballName,
        state: 'uploaded',
        digest: tarballDigest,
        size: tarballBytes.length,
      },
    ]
  );
  await runGithubScript(stageScript, {
    github: retry.github,
    context: baseContext,
    core: retry.core,
    env: baseEnv,
    cwd: root,
  });
  assert.equal(retry.calls.createRelease, 0);
  assert.deepEqual(retry.calls.uploadReleaseAsset, [metaName]);
  assert.equal(retry.outputs.release_id, '77');

  // 3. Digest mismatch on existing draft asset fails closed.
  const mismatch = makeHarness(
    [existingDraft],
    [
      {
        id: 101,
        name: tarballName,
        state: 'uploaded',
        digest: 'sha256:' + 'f'.repeat(64),
        size: tarballBytes.length,
      },
    ]
  );
  await assert.rejects(
    () =>
      runGithubScript(stageScript, {
        github: mismatch.github,
        context: baseContext,
        core: mismatch.core,
        env: baseEnv,
        cwd: root,
      }),
    /Asset mismatch/
  );

  // 4. Unfinished asset state fails closed.
  const unfinished = makeHarness(
    [existingDraft],
    [
      {
        id: 101,
        name: tarballName,
        state: 'starter',
        digest: tarballDigest,
        size: tarballBytes.length,
      },
    ]
  );
  await assert.rejects(
    () =>
      runGithubScript(stageScript, {
        github: unfinished.github,
        context: baseContext,
        core: unfinished.core,
        env: baseEnv,
        cwd: root,
      }),
    /Unfinished asset/
  );

  // 5. Already published release refuses to overwrite.
  const published = makeHarness([{ ...existingDraft, draft: false }]);
  await assert.rejects(
    () =>
      runGithubScript(stageScript, {
        github: published.github,
        context: baseContext,
        core: published.core,
        env: baseEnv,
        cwd: root,
      }),
    /refusing to overwrite published assets/
  );

  // 6. Wrong author or target commit fails closed.
  for (const bad of [
    { ...existingDraft, author: { login: 'someone-else' } },
    { ...existingDraft, target_commitish: '9'.repeat(40) },
  ]) {
    const h = makeHarness([bad]);
    await assert.rejects(
      () =>
        runGithubScript(stageScript, {
          github: h.github,
          context: baseContext,
          core: h.core,
          env: baseEnv,
          cwd: root,
        }),
      /Unverified draft or release/
    );
  }

  // 7. Attest download step verifies digests and rejects tampered download bytes;
  //    publish step re-verifies assets and flips draft=false.
  const manifestJson = JSON.stringify([
    { name: tarballName, digest: tarballDigest, size: tarballBytes.length },
    { name: metaName, digest: metaDigest, size: metaBytes.length },
  ]);
  const attestScript = getGithubScript('attest', 'Download and verify staged tarballs for attestation');
  const publishScript = getGithubScript('publish', 'Publish verified GitHub Release');
  const attestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-attest-run-'));
  t.after(() => fs.rmSync(attestDir, { recursive: true, force: true }));

  let releaseState = { ...existingDraft };
  const releaseAssets = [
    { id: 101, name: tarballName, state: 'uploaded', digest: tarballDigest, size: tarballBytes.length },
    { id: 102, name: metaName, state: 'uploaded', digest: metaDigest, size: metaBytes.length },
  ];
  let returnTampered = false;
  const sharedGithub = {
    rest: {
      repos: {
        getCommit: async () => ({ data: { sha: sourceSha } }),
        getRelease: async () => ({ data: releaseState }),
        listReleaseAssets: async () => releaseAssets,
        getReleaseAsset: async () => ({
          data: returnTampered ? Buffer.from('tampered-tarball-payload-xxxx') : tarballBytes,
        }),
        updateRelease: async ({ draft }) => {
          releaseState = { ...releaseState, draft, published_at: '2026-12-31T18:00:00Z' };
          return { data: releaseState };
        },
        getReleaseByTag: async () => ({ data: releaseState }),
      },
    },
    paginate: async (fn, params) => fn(params),
  };
  const sharedCore = { setOutput: () => undefined, info: () => undefined };
  const sharedEnv = {
    RELEASE_ID: String(existingDraft.id),
    WAS_DRAFT: 'true',
    TAG: tag,
    SOURCE_SHA: sourceSha,
    MAIN_SHA: mainSha,
    ASSETS_MANIFEST: manifestJson,
  };

  await runGithubScript(attestScript, {
    github: sharedGithub,
    context: baseContext,
    core: sharedCore,
    env: sharedEnv,
    cwd: attestDir,
  });
  assert.deepEqual(fs.readFileSync(path.join(attestDir, 'dist', tarballName)), tarballBytes);

  returnTampered = true;
  await assert.rejects(
    () =>
      runGithubScript(attestScript, {
        github: sharedGithub,
        context: baseContext,
        core: sharedCore,
        env: sharedEnv,
        cwd: attestDir,
      }),
    /Downloaded archive digest mismatch/
  );
  returnTampered = false;

  await runGithubScript(publishScript, {
    github: sharedGithub,
    context: baseContext,
    core: sharedCore,
    env: sharedEnv,
    cwd: attestDir,
  });
  assert.equal(releaseState.draft, false);

  // 8. Path traversal in staged-assets.json fails closed.
  const traversalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-stage-traversal-'));
  t.after(() => fs.rmSync(traversalRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(traversalRoot, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(traversalRoot, 'outside.txt'), 'secret\n');
  fs.writeFileSync(path.join(traversalRoot, 'dist/release-notes.md'), 'Release notes\n');
  fs.writeFileSync(
    path.join(traversalRoot, 'dist/staged-assets.json'),
    JSON.stringify(['dist/../outside.txt'])
  );
  const traversalHarness = makeHarness();
  await assert.rejects(
    () =>
      runGithubScript(stageScript, {
        github: traversalHarness.github,
        context: baseContext,
        core: traversalHarness.core,
        env: baseEnv,
        cwd: traversalRoot,
      }),
    /Artifact path escapes dist directory/
  );
});

test('try-reuse-image slurps paginated gh api output across >100 releases', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-reuse-paginated-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });

  const tag = 'v0.3.11';
  const sourceSha = '1'.repeat(40);
  const digest = 'sha256:' + 'a'.repeat(64);
  const repo = 'GroepOnline/chefgroep-commander';
  const imageMeta = JSON.stringify({
    image: `ghcr.io/${repo.toLowerCase()}`,
    tag,
    source_sha: sourceSha,
    digest,
  });

  const page1 = JSON.stringify([{ id: 1, tag_name: 'v0.1.0', draft: false }]);
  const page2 = JSON.stringify([
    {
      id: 101,
      tag_name: tag,
      draft: true,
      prerelease: false,
      target_commitish: sourceSha,
      author: { login: 'github-actions[bot]' },
      assets: [{ id: 555, name: 'release-image.json', state: 'uploaded' }],
    },
  ]);

  fs.writeFileSync(
    path.join(binDir, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"releases/assets/555"* ]]; then
  printf '%s' '${imageMeta}'
  exit 0
fi
if [[ "$*" == *"--paginate"* ]]; then
  if [[ "$*" == *"--slurp"* ]]; then
    printf '[%s,%s]' '${page1}' '${page2}'
  else
    printf '%s%s' '${page1}' '${page2}'
  fi
  exit 0
fi
exit 1
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(binDir, 'docker'),
    `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "manifest" && "$2" == "inspect" && "$3" == "ghcr.io/${repo.toLowerCase()}@${digest}" ]]
`,
    { mode: 0o755 }
  );

  const scriptPath = path.resolve('scripts/ci/stage-release-artifacts.sh');
  const res = spawnSync('bash', [scriptPath, 'try-reuse-image'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH || ''}`,
      GITHUB_REPOSITORY: repo,
      TAG: tag,
      SOURCE_SHA: sourceSha,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(root, 'dist/release-image.json'), 'utf8')),
    JSON.parse(imageMeta)
  );
});
