#!/usr/bin/env node
// Commander update awareness: compare the installed release-manifest version
// against the latest GitHub Release. Check-only by design; applying updates
// stays a deliberate act through deploy/linux/update.sh (canary/rollback
// culture, docs/MIGRATION.md "Update awareness").
//
// Exit codes: 0 = up to date, 3 = update available, 4 = unknown (no manifest,
// authentication unavailable, foreign/ambiguous native asset, or release API unreachable).
// Exit 3 is only a verified newer release this host can install.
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

export function hostNativeTarget(platform = process.platform, arch = process.arch) {
  if (platform !== 'linux') return null;
  if (arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return null;
}

export function pickAssets(assets, hostTarget) {
  // Production cuts are named with one native target. A foreign-arch tarball,
  // a source bundle, or more than one match for this host is not installable.
  if (typeof hostTarget !== 'string' || !/^[A-Za-z0-9._-]+$/.test(hostTarget)) return null;
  const named = (assets || []).filter((asset) => asset && typeof asset.name === 'string');
  const suffix = `-${hostTarget}.tar.gz`;
  const tarballs = named.filter((asset) => asset.name.endsWith(suffix));
  if (tarballs.length !== 1) return null;
  const sidecars = named.filter((asset) => asset.name === `${tarballs[0].name}.sha256`);
  if (sidecars.length !== 1) return null;
  return { tarball: tarballs[0], sidecar: sidecars[0] };
}

function lookupTimeoutMs() {
  const raw = process.env.COMMANDER_UPDATE_CHECK_TIMEOUT_MS;
  if (raw === undefined || raw === '') return 20_000;
  if (!/^[1-9]\d{2,5}$/.test(raw)) return 20_000;
  return Number(raw);
}

function fetchLatest(repo) {
  // The repo is private, so anonymous access fails closed. gh reads
  // GH_TOKEN/GITHUB_TOKEN itself; a token must never appear in process
  // arguments, where other local users can read it. Bounded so doctor and the
  // daily timer cannot hang.
  const gh = spawnSync('gh', ['api', `repos/${repo}/releases/latest`], {
    encoding: 'utf8', timeout: lookupTimeoutMs(), killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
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
  const hostTarget = hostNativeTarget();
  const status = decideUpdate(installed, release.tag_name);
  const report = {
    installed_version: installed.version,
    installed_git_sha: installed.gitSha,
    latest_tag: release.tag_name,
    latest_published_at: release.published_at || '',
    host_native_target: hostTarget,
    update_available: status === 'available',
    assets: status === 'available' ? pickAssets(release.assets || [], hostTarget) : null,
  };
  if (report.update_available && !report.assets) {
    report.update_available = false;
    report.error = hostTarget
      ? `latest release has no ${hostTarget} tarball+sidecar pair; update manually`
      : 'this host has no supported native target; update manually';
  }
  console.log(JSON.stringify(report));
  process.exit(status === 'available' && report.assets ? 3 : status === 'current' ? 0 : 4);
}

if (process.argv[1] && process.argv[1].endsWith('check-update.mjs')) main();
