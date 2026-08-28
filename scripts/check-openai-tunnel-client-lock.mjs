#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = path.join(ROOT, 'third_party/openai-tunnel-client.lock.json');
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const sumsPath = path.join(ROOT, 'third_party/openai-tunnel-client.SHA256SUMS.txt');
const sumsBytes = fs.readFileSync(sumsPath);
const sums = sumsBytes.toString('utf8');
const sumsDigest = crypto.createHash('sha256').update(sumsBytes).digest('hex');
const license = fs.readFileSync(path.join(ROOT, 'LICENSES/openai-tunnel-client-Apache-2.0.txt'), 'utf8');
const notice = fs.readFileSync(path.join(ROOT, 'LICENSES/openai-tunnel-client-NOTICE.txt'), 'utf8');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const SHA = /^[a-f0-9]{64}$/;
const GIT = /^[a-f0-9]{40}$/;

if (lock.schema !== 'chefgroep-commander.openai-tunnel-client.lock/v1') fail('unexpected lock schema');
if (lock.release.tag !== 'v0.0.13') fail('tag must be the exact pin v0.0.13, not latest');
if (lock.release.version === 'latest' || lock.release.tag === 'latest') fail('latest is forbidden');
if (lock.release.prerelease !== false) fail('prerelease tags are forbidden');
if (!GIT.test(lock.release.source_commit)) fail('source_commit must be 40 hex');
if (lock.repository.license_spdx !== 'Apache-2.0') fail('license must be Apache-2.0');
if (!license.includes('Apache License')) fail('Apache license snapshot missing');
if (!notice.includes('Copyright 2026 OpenAI')) fail('NOTICE missing OpenAI copyright');
if (lock.pin_policy.binaries_in_git !== false) fail('binaries must not be committed');
if (lock.fleet.chosen_flavor !== 'tunnel-client-runtime') fail('fleet flavor must be tunnel-client-runtime');

const required = ['linux-amd64', 'linux-arm64'];
const triples = lock.artifacts.fleet_runtime.map((a) => a.triple).sort();
if (JSON.stringify(triples) !== JSON.stringify(required)) fail(`fleet triples ${triples} != ${required}`);

for (const art of lock.artifacts.fleet_runtime) {
  if (!SHA.test(art.sha256)) fail(`bad sha256 for ${art.name}`);
  if (!art.fleet_required) fail(`${art.triple} must be fleet_required`);
  if (art.os !== 'linux') fail(`${art.name} is not linux`);
  if (!['amd64', 'arm64'].includes(art.arch)) fail(`${art.name} arch not in fleet`);
  if (!sums.includes(`${art.sha256}  ${art.name}`)) {
    fail(`SHA256SUMS.txt does not contain ${art.name} ${art.sha256}`);
  }
  if (art.url.includes('latest')) fail(`${art.name} URL uses latest`);
}

if (lock.artifacts.checksum_manifest.sha256 !== sumsDigest) {
  fail('SHA256SUMS.txt digest drift');
}

console.log(`openai-tunnel-client lock ok ${lock.release.tag} ${lock.release.source_commit}`);
