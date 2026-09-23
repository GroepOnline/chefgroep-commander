#!/usr/bin/env node
// Commander update awareness: compare the installed release-manifest version
// against the latest GitHub Release. Check-only by design; applying updates
// stays a deliberate act through deploy/linux/update.sh (canary/rollback
// culture, docs/MIGRATION.md "Update awareness").
//
// Exit codes: 0 = up to date, 3 = update available, 4 = unknown (no manifest,
// no credentials, or GitHub unreachable). Never exit non-zero for "update
// available" so callers can distinguish it from real errors (1/2).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function parseTag(tag) {
  if (typeof tag !== 'string') return null;
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

export function readInstalledVersion(installRoot) {
  const manifestPath = path.join(installRoot, 'current', 'release-manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
  if (manifest.product !== 'chefgroep-commander' || !manifest.version) return null;
  return { version: manifest.version, gitSha: manifest.git_sha || '' };
}

export function decideUpdate(installed, latestTag) {
  const installedSemver = parseTag(`v${installed.version}`);
  const latestSemver = parseTag(latestTag);
  if (!installedSemver || !latestSemver) return 'unknown';
  return compareSemver(installedSemver, latestSemver) < 0 ? 'available' : 'current';
}

export function pickAssets(assets) {
  // A published release carries exactly one native tarball plus its .sha256
  // sidecar (and a SHA256SUMS). Anything else means the release shape changed;
  // refuse instead of guessing.
  const tarballs = assets.filter((a) => a.name.endsWith('.tar.gz'));
  if (tarballs.length !== 1) return null;
  const sidecar = assets.find((a) => a.name === `${tarballs[0].name}.sha256`);
  if (!sidecar) return null;
  return { tarball: tarballs[0], sidecar };
}

function fetchLatest(repo) {
  // Prefer gh (managed auth); fall back to curl + GITHUB_TOKEN. The repo is
  // private, so anonymous API access is not an option — fail closed.
  const gh = spawnSync('gh', ['api', `repos/${repo}/releases/latest`], { encoding: 'utf8' });
  if (gh.status === 0 && gh.stdout) {
    try { return JSON.parse(gh.stdout); } catch { /* fall through */ }
  }
  if (process.env.GITHUB_TOKEN) {
    const curl = spawnSync('curl', [
      '-fsSL', '--max-time', '20',
      '-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN}`,
      `https://api.github.com/repos/${repo}/releases/latest`,
    ], { encoding: 'utf8' });
    if (curl.status === 0 && curl.stdout) {
      try { return JSON.parse(curl.stdout); } catch { /* fall through */ }
    }
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const rootFlag = args.find((a) => a.startsWith('--install-root='));
  const installRoot = rootFlag ? rootFlag.split('=')[1]
    : process.env.COMMANDER_INSTALL_ROOT || `${process.env.HOME}/.local/share/chefgroep-commander`;
  const repo = 'GroepOnline/chefgroep-commander';

  const installed = readInstalledVersion(installRoot);
  if (!installed) {
    console.error('update-check: no installed release manifest found');
    process.exit(4);
  }
  const release = fetchLatest(repo);
  if (!release || !release.tag_name) {
    console.error('update-check: unable to determine latest release (needs gh or GITHUB_TOKEN)');
    process.exit(4);
  }
  const status = decideUpdate(installed, release.tag_name);
  const report = {
    installed_version: installed.version,
    installed_git_sha: installed.gitSha,
    latest_tag: release.tag_name,
    latest_published_at: release.published_at || '',
    update_available: status === 'available',
    assets: status === 'available' ? pickAssets(release.assets || []) : null,
  };
  if (report.update_available && !report.assets) {
    report.update_available = false;
    report.error = 'latest release has no single tarball+sidecar pair; update manually';
  }
  console.log(JSON.stringify(report));
  process.exit(status === 'available' && report.assets ? 3 : status === 'current' ? 0 : 4);
}

if (process.argv[1] && process.argv[1].endsWith('check-update.mjs')) main();
