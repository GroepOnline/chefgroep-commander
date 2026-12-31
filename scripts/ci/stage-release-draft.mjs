import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export async function stageDraftRelease({ github, context, core, env = process.env }) {
  const { owner, repo } = context.repo;
  const tag = env.TAG || '';
  const sourceSha = env.SOURCE_SHA || '';
  const mainSha = env.MAIN_SHA || '';
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) throw new Error('Invalid release tag');
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) throw new Error('Invalid source commit SHA');
  if (!/^[a-f0-9]{40}$/.test(mainSha) || context.sha !== mainSha) {
    throw new Error('Workflow commit does not match main dispatch commit');
  }

  const distDir = path.resolve('dist');
  const distPrefix = `${distDir}${path.sep}`;
  const assetPaths = JSON.parse(fs.readFileSync(path.join(distDir, 'staged-assets.json'), 'utf8'));
  if (!Array.isArray(assetPaths) || !assetPaths.length) {
    throw new Error('Missing staged asset list');
  }
  const notes = fs.readFileSync(path.join(distDir, 'release-notes.md'), 'utf8');
  const realDistDir = fs.realpathSync(distDir);
  const realDistPrefix = `${realDistDir}${path.sep}`;
  const assets = new Map();
  for (const filePath of assetPaths) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new Error('Invalid staged artifact path');
    }
    const resolvedPath = path.resolve(filePath);
    if (!resolvedPath.startsWith(distPrefix)) {
      throw new Error(`Artifact path escapes dist directory: ${filePath}`);
    }
    const realPath = fs.realpathSync(resolvedPath);
    if (!realPath.startsWith(realDistPrefix)) {
      throw new Error(`Artifact symlink escapes dist directory: ${filePath}`);
    }
    const name = path.basename(realPath);
    const data = fs.readFileSync(realPath);
    if (!data.length || assets.has(name)) throw new Error('Empty or duplicate artifact');
    const digest = `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`;
    assets.set(name, { data, digest });
  }

  const repos = github.rest.repos;
  async function checkTag() {
    const { data } = await repos.getCommit({ owner, repo, ref: `refs/tags/${tag}` });
    if (data.sha !== sourceSha) throw new Error('Tag moved');
  }
  await checkTag();

  const releases = await github.paginate(repos.listReleases, { owner, repo, per_page: 100 });
  const matches = releases.filter((r) => r.tag_name === tag);
  if (matches.length > 1) throw new Error('Ambiguous tag');
  let release = matches[0];
  if (release && !release.draft) {
    throw new Error(
      `GitHub Release ${tag} already exists; refusing to overwrite published assets`
    );
  }

  const title = `ChefGroep Commander ${tag}`;
  if (!release) {
    release = (
      await repos.createRelease({
        owner,
        repo,
        tag_name: tag,
        target_commitish: sourceSha,
        name: title,
        body: notes,
        draft: true,
      })
    ).data;
    if (!release.draft) throw new Error('Draft required');
  }

  if (
    !Number.isSafeInteger(release.id) ||
    release.id <= 0 ||
    !release.draft ||
    release.prerelease ||
    release.tag_name !== tag ||
    release.name !== title ||
    release.target_commitish !== sourceSha ||
    release.author?.login !== 'github-actions[bot]'
  ) {
    throw new Error('Unverified draft or release');
  }

  const id = { owner, repo, release_id: release.id };
  async function missing() {
    const rows = await github.paginate(repos.listReleaseAssets, { ...id, per_page: 100 });
    const pending = new Set(assets.keys());
    for (const a of rows) {
      const expected = assets.get(a.name);
      if (!pending.delete(a.name)) throw new Error('Unexpected or duplicate asset');
      if (a.state !== 'uploaded') {
        throw new Error(
          `Unfinished asset ${a.name} on release ${release.id}. Inspect the upload before retrying. No asset was replaced.`
        );
      }
      if (a.digest !== expected.digest || a.size !== expected.data.length) {
        throw new Error('Asset mismatch');
      }
    }
    return pending;
  }

  const pending = await missing();
  for (const name of pending) {
    const { data } = assets.get(name);
    let contentType = 'application/octet-stream';
    if (name.endsWith('.tar.gz')) contentType = 'application/gzip';
    else if (name.endsWith('.json')) contentType = 'application/json';
    await repos.uploadReleaseAsset({
      ...id,
      name,
      data,
      headers: {
        'content-type': contentType,
        'content-length': data.length,
      },
    });
  }

  if ((await missing()).size) throw new Error('Incomplete readback');
  await checkTag();

  const manifest = Array.from(assets.entries()).map(([name, info]) => ({
    name,
    digest: info.digest,
    size: info.data.length,
  }));
  core.setOutput('release_id', String(release.id));
  core.setOutput('was_draft', release.draft ? 'true' : 'false');
  core.setOutput('assets_manifest', JSON.stringify(manifest));
}
