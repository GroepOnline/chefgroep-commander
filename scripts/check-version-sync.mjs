#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveRoot(argvRoot) {
  if (argvRoot) {
    return path.resolve(argvRoot);
  }
  const git = spawnSync('git', ['-C', SCRIPT_DIR, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (git.status === 0 && git.stdout.trim()) {
    return path.resolve(git.stdout.trim());
  }
  return path.resolve(SCRIPT_DIR, '..');
}

function readPackageVersion(root) {
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return { error: 'missing root package.json' };
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {
    return { error: 'malformed root package.json' };
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return { error: 'malformed root package.json' };
  }
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
    return { error: 'missing root package.json version' };
  }
  return { value: pkg.version };
}

function readPackageLockVersion(root) {
  const lockPath = path.join(root, 'package-lock.json');
  if (!fs.existsSync(lockPath)) {
    return { error: 'missing root package-lock.json' };
  }
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return { error: 'malformed root package-lock.json' };
  }
  if (!lock || typeof lock !== 'object' || Array.isArray(lock)) {
    return { error: 'malformed root package-lock.json' };
  }
  const top = typeof lock.version === 'string' ? lock.version : '';
  const rootPackage = lock.packages?.[''];
  const nested = typeof rootPackage?.version === 'string' ? rootPackage.version : '';
  if (!top || !nested) return { error: 'missing root package-lock.json version' };
  if (top !== nested)
    return { error: `package-lock version mismatch: top=${top} packages[""]=${nested}` };
  return { value: top };
}

function readWorkspacePackageVersion(root) {
  const cargoPath = path.join(root, 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) {
    return { error: 'missing root Cargo.toml' };
  }
  const cargo = fs.readFileSync(cargoPath, 'utf8');
  const blockMatch = cargo.match(/\[workspace\.package\][\s\S]*?(?=\n\[|$)/);
  if (!blockMatch) {
    return { error: 'missing [workspace.package] block in Cargo.toml' };
  }
  const versionMatch = blockMatch[0].match(/^\s*version\s*=\s*"([^"]+)"/m);
  if (!versionMatch) {
    return { error: 'missing [workspace.package] version in Cargo.toml' };
  }
  return { value: versionMatch[1] };
}

function readCargoLockWorkspaceVersions(root, expectedVersion) {
  const cargoManifest = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
  const workspaceSection = cargoManifest.split(/^\[workspace\]\s*$/m)[1]?.split(/^\[/m)[0];
  const membersMatch = workspaceSection?.match(/^\s*members\s*=\s*\[([\s\S]*?)\]/m);
  if (!membersMatch) {
    if (!fs.existsSync(path.join(root, 'crates'))) {
      return { value: true };
    }
    return { error: 'missing [workspace] members in Cargo.toml' };
  }
  const memberPaths = [...membersMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  if (memberPaths.length === 0) {
    return { value: true };
  }
  const lockPath = path.join(root, 'Cargo.lock');
  if (!fs.existsSync(lockPath)) {
    return { error: 'missing root Cargo.lock' };
  }

  const lockContent = fs.readFileSync(lockPath, 'utf8');
  const lockPackages = lockContent
    .split(/^\[\[package\]\]\s*$/m)
    .slice(1)
    .map((block) => ({
      name: block.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1],
      version: block.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1],
    }));

  for (const memberPath of memberPaths) {
    const manifestPath = path.join(root, memberPath, 'Cargo.toml');
    if (!fs.existsSync(manifestPath)) {
      return { error: 'missing Cargo workspace member manifest: ' + memberPath };
    }
    const memberText = fs.readFileSync(manifestPath, 'utf8');
    const packageSection = memberText.split(/^\[package\]\s*$/m)[1]?.split(/^\[/m)[0];
    const name = packageSection?.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
    if (!name) {
      return { error: 'missing Cargo package name: ' + memberPath };
    }
    const inheritedVersion = /^\s*version\.workspace\s*=\s*true\s*$/m.test(packageSection);
    const manifestVersion = inheritedVersion
      ? expectedVersion
      : packageSection.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
    if (manifestVersion !== expectedVersion) {
      return {
        error: 'version sync mismatch: ' + memberPath + '/Cargo.toml=' +
          (manifestVersion ?? 'missing') + ' Cargo.toml workspace.package=' + expectedVersion,
      };
    }

    const matches = lockPackages.filter((pkg) => pkg.name === name);
    if (matches.length !== 1) {
      return {
        error: 'Cargo.lock must contain exactly one ' + name +
          ' package (found ' + matches.length + ')',
      };
    }
    if (matches[0].version !== manifestVersion) {
      return {
        error: 'version sync mismatch: Cargo.lock ' + name + '=' +
          (matches[0].version ?? 'missing') +
          ' Cargo.toml workspace.package=' + expectedVersion,
      };
    }
  }
  return { value: true };
}

function readWorkspaceMemberVersions(root) {
  const packagesDir = path.join(root, 'packages');
  if (!fs.existsSync(packagesDir)) {
    return { value: [] };
  }
  const members = [];
  for (const entry of fs.readdirSync(packagesDir)) {
    const pkgPath = path.join(packagesDir, entry, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch {
      return { error: `malformed packages/${entry}/package.json` };
    }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      return { error: `malformed packages/${entry}/package.json` };
    }
    if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
      return { error: `missing version in packages/${entry}/package.json` };
    }
    members.push({ name: `packages/${entry}`, version: pkg.version });
  }
  return { value: members };
}

function readWorkspaceMemberLockVersions(root) {
  const packagesDir = path.join(root, 'packages');
  if (!fs.existsSync(packagesDir)) {
    return { value: [] };
  }
  const locks = [];
  for (const entry of fs.readdirSync(packagesDir).sort()) {
    const lockPath = path.join(packagesDir, entry, 'package-lock.json');
    if (!fs.existsSync(lockPath)) {
      continue;
    }
    const label = `packages/${entry}/package-lock.json`;
    let lock;
    try {
      lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      return { error: `malformed ${label}` };
    }
    if (!lock || typeof lock !== 'object' || Array.isArray(lock)) {
      return { error: `malformed ${label}` };
    }
    const top = typeof lock.version === 'string' ? lock.version.trim() : '';
    const rootPackage = lock.packages?.[''];
    const nested = typeof rootPackage?.version === 'string' ? rootPackage.version.trim() : '';
    if (!top || !nested) {
      return { error: `missing ${label} version` };
    }
    if (top !== nested) {
      return { error: `${label} version mismatch: top=${top} packages[""]=${nested}` };
    }
    locks.push({ name: label, version: top });
  }
  return { value: locks };
}

function readCloudflareContractVersion(root) {
  const contractPath = path.join(root, 'packages/mcp-cloudflare/src/contract.mjs');
  if (!fs.existsSync(contractPath)) {
    return { value: null };
  }
  const contract = fs.readFileSync(contractPath, 'utf8');
  const versionMatch = contract.match(/export const SERVER_VERSION = '([^']+)';/);
  if (!versionMatch) {
    return { error: 'missing SERVER_VERSION in packages/mcp-cloudflare/src/contract.mjs' };
  }
  return { value: versionMatch[1] };
}

const ROOT = resolveRoot(process.argv[2]);
const pkg = readPackageVersion(ROOT);
if (pkg.error) {
  console.error(pkg.error);
  process.exit(1);
}

const lock = readPackageLockVersion(ROOT);
if (lock.error) {
  console.error(lock.error);
  process.exit(1);
}
if (lock.value !== pkg.value) {
  console.error(
    `version sync mismatch: package-lock.json=${lock.value} root package.json=${pkg.value}`
  );
  process.exit(1);
}

const cargo = readWorkspacePackageVersion(ROOT);
if (cargo.error) {
  console.error(cargo.error);
  process.exit(1);
}

if (pkg.value !== cargo.value) {
  console.error(
    `version sync mismatch: package.json=${pkg.value} Cargo.toml workspace.package=${cargo.value}`
  );
  process.exit(1);
}

const cargoLock = readCargoLockWorkspaceVersions(ROOT, cargo.value);
if (cargoLock.error) {
  console.error(cargoLock.error);
  process.exit(1);
}

const members = readWorkspaceMemberVersions(ROOT);
if (members.error) {
  console.error(members.error);
  process.exit(1);
}
const drifted = members.value.filter((m) => m.version !== pkg.value);
if (drifted.length > 0) {
  for (const m of drifted) {
    console.error(`version sync mismatch: ${m.name}=${m.version} root package.json=${pkg.value}`);
  }
  process.exit(1);
}

const memberLocks = readWorkspaceMemberLockVersions(ROOT);
if (memberLocks.error) {
  console.error(memberLocks.error);
  process.exit(1);
}
const driftedLocks = memberLocks.value.filter((m) => m.version !== pkg.value);
if (driftedLocks.length > 0) {
  for (const m of driftedLocks) {
    console.error(`version sync mismatch: ${m.name}=${m.version} root package.json=${pkg.value}`);
  }
  process.exit(1);
}

const cloudflareContract = readCloudflareContractVersion(ROOT);
if (cloudflareContract.error) {
  console.error(cloudflareContract.error);
  process.exit(1);
}
if (cloudflareContract.value !== null && cloudflareContract.value !== pkg.value) {
  console.error(
    `version sync mismatch: packages/mcp-cloudflare/src/contract.mjs=${cloudflareContract.value} root package.json=${pkg.value}`
  );
  process.exit(1);
}
