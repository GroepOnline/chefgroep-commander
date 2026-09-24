#!/usr/bin/env node
// Commander update awareness: compare the installed release-manifest version
// against the latest GitHub Release. Check-only by design; applying updates
// stays a deliberate act through deploy/linux/update.sh (canary/rollback
// culture, docs/MIGRATION.md "Update awareness").
//
// Exit codes: 0 = up to date, 3 = update available, 4 = unknown (no manifest,
// no credentials, or GitHub unreachable). Never exit non-zero for "update
// available" as a generic failure: callers distinguish status 3 from errors.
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

export function pickAssets(assets, { platform = process.platform, arch = process.arch } = {}) {
  const target = platform === 'linux' && ({ x64: 'x86_64', arm64: 'aarch64' })[arch];
  if (!target || !Array.isArray(assets)) return null;
  const namePattern = new RegExp(`^chefgroep-commander-[a-f0-9]{12,40}-${target}-unknown-linux-gnu\\.tar\\.gz$`);
  const tarballs = assets.filter((a) => typeof a?.name === 'string' && namePattern.test(a.name));
  if (tarballs.length !== 1) return null;
  const sidecars = assets.filter((a) => a?.name === `${tarballs[0].name}.sha256`);
  if (sidecars.length !== 1) return null;
  return { tarball: tarballs[0], sidecar: sidecars[0] };
}

function fetchLatest(repo) {
  // gh uses managed auth, including GITHUB_TOKEN, without putting credentials
  // in process arguments. Bound network failure so doctor cannot hang forever.
  const gh = spawnSync('gh', ['api', `repos/${repo}/releases/latest`], {
    encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
  });
  if (gh.status === 0 && gh.stdout) {
    try { return JSON.parse(gh.stdout); } catch { /* fall through */ }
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
    console.error('update-check: unable to determine latest release (needs authenticated gh)');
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
    report.error = 'latest release has no unique native tarball+sidecar for this host; update manually';
  }
  console.log(JSON.stringify(report));
  process.exit(status === 'available' && report.assets ? 3 : status === 'current' ? 0 : 4);
}

if (process.argv[1] && process.argv[1].endsWith('check-update.mjs')) main();
