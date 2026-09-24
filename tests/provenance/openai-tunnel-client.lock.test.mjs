import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('openai-tunnel-client lock is an exact v0.0.14 pin with linux amd64/arm64 runtime zips', () => {
  const lock = JSON.parse(read('third_party/openai-tunnel-client.lock.json'));
  assert.equal(lock.schema, 'chefgroep-commander.openai-tunnel-client.lock/v1');
  assert.equal(lock.release.tag, 'v0.0.14');
  assert.notEqual(lock.release.tag, 'latest');
  assert.equal(lock.release.prerelease, false);
  assert.match(lock.release.source_commit, /^[a-f0-9]{40}$/);
  assert.equal(lock.release.source_commit, '0f870e50a973fa820d4c409000059e181e8d242b');
  assert.equal(lock.fleet.chosen_flavor, 'tunnel-client-runtime');
  assert.deepEqual(lock.fleet.required_triples, ['linux-amd64', 'linux-arm64']);
  assert.equal(lock.pin_policy.binaries_in_git, false);
  assert.ok(lock.not.includes('required for commanderd or gateway health'));
  const triples = lock.artifacts.fleet_runtime.map((a) => a.triple);
  assert.deepEqual(triples.sort(), ['linux-amd64', 'linux-arm64']);
  for (const art of lock.artifacts.fleet_runtime) {
    assert.match(art.sha256, /^[a-f0-9]{64}$/);
    assert.equal(art.flavor, 'tunnel-client-runtime');
    assert.doesNotMatch(art.url, /latest/);
  }
});

test('SHA256SUMS snapshot matches fleet runtime zip hashes', () => {
  const lock = JSON.parse(read('third_party/openai-tunnel-client.lock.json'));
  const sums = read('third_party/openai-tunnel-client.SHA256SUMS.txt');
  const digest = crypto.createHash('sha256').update(sums, 'utf8').digest('hex');
  assert.equal(lock.artifacts.checksum_manifest.sha256, digest);
  for (const art of lock.artifacts.fleet_runtime) {
    assert.match(sums, new RegExp(`${art.sha256}  ${art.name}`));
  }
});

test('Apache-2.0 license and NOTICE snapshots are present', () => {
  const license = read('LICENSES/openai-tunnel-client-Apache-2.0.txt');
  const notice = read('LICENSES/openai-tunnel-client-NOTICE.txt');
  assert.match(license, /Apache License/);
  assert.match(notice, /Copyright 2026 OpenAI/);
});

test('commanderd has no OpenAI dependency', () => {
  const cargo = read('crates/commanderd/Cargo.toml');
  const lockfile = read('Cargo.lock');
  const lib = read('crates/commanderd/src/lib.rs');
  const readme = read('crates/commanderd/README.md');
  assert.doesNotMatch(cargo, /openai|tunnel-client/i);
  const commanderBlock = lockfile.split('[[package]]').find((block) =>
    block.includes('name = "commanderd"'),
  );
  assert.ok(commanderBlock, 'commanderd package block missing from Cargo.lock');
  assert.doesNotMatch(commanderBlock, /openai|tunnel-client/i);
  assert.doesNotMatch(lib, /openai|tunnel-client/i);
  assert.match(readme, /no OpenAI dependency/i);
});

test('architecture docs state commanderd has no OpenAI dependency and no public inbound from this adapter', () => {
  const arch = read('docs/ARCHITECTURE.md');
  assert.match(arch, /commanderd`? has no OpenAI dependency/i);
  assert.match(arch, /no public inbound port/i);
  assert.match(arch, /optional OpenAI-specific private ingress/i);
  assert.match(arch, /ADR-0007/);
});

test('check-openai-tunnel-client-lock script exits 0', () => {
  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/check-openai-tunnel-client-lock.mjs')],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
