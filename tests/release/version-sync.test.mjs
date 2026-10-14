import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/check-version-sync.mjs');

function runCheck(fixtureRoot) {
  return spawnSync(process.execPath, [SCRIPT, fixtureRoot], { encoding: 'utf8' });
}

function writeFixture(
  dir,
  {
    packageVersion,
    cargoVersion,
    omitCargoVersion = false,
    packages = {},
    cloudflareContractVersion,
  } = {}
) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version: packageVersion }, null, 2)}\n`
  );
  fs.writeFileSync(
    path.join(dir, 'package-lock.json'),
    `${JSON.stringify(
      {
        name: 'fixture',
        version: packageVersion,
        lockfileVersion: 3,
        packages: { '': { name: 'fixture', version: packageVersion } },
      },
      null,
      2
    )}\n`
  );
  const cargoLines = ['[workspace]', 'members = []', '', '[workspace.package]'];
  if (!omitCargoVersion && cargoVersion !== undefined) {
    cargoLines.push(`version = "${cargoVersion}"`);
  }
  cargoLines.push('edition = "2021"', '');
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), cargoLines.join('\n'));
  for (const [name, version] of Object.entries(packages)) {
    const pkgDir = path.join(dir, 'packages', name);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      `${JSON.stringify({ name: `@fixture/${name}`, version }, null, 2)}\n`
    );
  }
  if (cloudflareContractVersion !== undefined) {
    const contractDir = path.join(dir, 'packages', 'mcp-cloudflare', 'src');
    fs.mkdirSync(contractDir, { recursive: true });
    fs.writeFileSync(
      path.join(contractDir, 'contract.mjs'),
      `export const SERVER_VERSION = '${cloudflareContractVersion}';\n`
    );
  }
}

test('in-sync fixture passes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', cargoVersion: '0.1.0' });
    const r = runCheck(dir);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('package-lock version drift exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', cargoVersion: '0.1.0' });
    fs.writeFileSync(
      path.join(dir, 'package-lock.json'),
      `${JSON.stringify({ version: '0.0.9', packages: { '': { version: '0.0.9' } } }, null, 2)}\n`
    );
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /version sync mismatch: package-lock\.json=0\.0\.9 root package\.json=0\.1\.0/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing package-lock exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', cargoVersion: '0.1.0' });
    fs.unlinkSync(path.join(dir, 'package-lock.json'));
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /missing root package-lock\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mismatch exits non-zero and names both values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', cargoVersion: '0.2.0' });
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /version sync mismatch: package\.json=0\.1\.0 Cargo\.toml workspace\.package=0\.2\.0/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing [workspace.package] version exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', omitCargoVersion: true });
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /missing \[workspace\.package\] version in Cargo\.toml/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace package drift exits non-zero and names the package', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, {
      packageVersion: '0.1.0',
      cargoVersion: '0.1.0',
      packages: { gateway: '0.1.0', jobs: '0.0.9' },
    });
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /version sync mismatch: packages\/jobs=0\.0\.9 root package\.json=0\.1\.0/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace package missing version exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, { packageVersion: '0.1.0', cargoVersion: '0.1.0' });
    const pkgDir = path.join(dir, 'packages', 'audit');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      `${JSON.stringify({ name: '@fixture/audit' }, null, 2)}\n`
    );
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /missing version in packages\/audit\/package\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cloudflare contract version drift exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-version-sync-'));
  try {
    writeFixture(dir, {
      packageVersion: '0.1.0',
      cargoVersion: '0.1.0',
      packages: { 'mcp-cloudflare': '0.1.0' },
      cloudflareContractVersion: '0.0.9',
    });
    const r = runCheck(dir);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /version sync mismatch: packages\/mcp-cloudflare\/src\/contract\.mjs=0\.0\.9 root package\.json=0\.1\.0/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-version-sync script exits 0 on repo root', () => {
  const r = spawnSync(process.execPath, [SCRIPT, ROOT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('the checked-in Commander release manifests agree before publication', () => {
  const r = runCheck(ROOT);
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
