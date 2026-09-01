#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireBuild = process.argv.includes('--build');
const sanitizedPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const checks = [];

function pass(name, detail) {
  checks.push({ name, ok: true, detail });
}

function fail(name, detail) {
  checks.push({ name, ok: false, detail });
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });
}

function checkNode22() {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(process.version);
  if (!match) return fail('node-version', `unparseable ${process.version}`);
  const [, major, minor] = match.map(Number);
  if (major !== 22 || minor < 13) {
    return fail('node-version', `expected Node 22.13+, got ${process.version}`);
  }
  pass('node-version', process.version);
}

function checkFts5() {
  try {
    new DatabaseSync(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    pass('node-sqlite-fts5', process.execPath);
  } catch (error) {
    fail('node-sqlite-fts5', error.message);
  }
}

function checkSanitizedNode() {
  const probe = run('node', ['-e', 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)");process.stdout.write(process.version)'], {
    env: { PATH: sanitizedPath },
  });
  if (probe.status !== 0) {
    return fail('sanitized-node-fts5', (probe.stderr || probe.stdout || `exit ${probe.status}`).trim());
  }
  if (!/^v22\.(?:1[3-9]|2\d|[3-9]\d)\./.test(probe.stdout.trim())) {
    return fail('sanitized-node-fts5', `expected Node 22.13+, got ${probe.stdout.trim()}`);
  }
  pass('sanitized-node-fts5', probe.stdout.trim());
}

function checkConfig() {
  const configPath = path.join(ROOT, '.cursor/environment.json');
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    return fail('environment-config', error.message);
  }
  const terminal = config.terminals?.find((item) => item.name === 'commander-gateway');
  const command = terminal?.command ?? '';
  const valid = config.install === 'bash scripts/cloud-agent-install.sh'
    && config.ports?.some((item) => item.port === 18791)
    && command.includes('COMMANDER_HOST=127.0.0.1')
    && command.includes('COMMANDER_DEVICE_ID="dev-cloud-$(hostname)"')
    && command.includes('COMMANDER_COMMANDERD_BIN="$PWD/target/release/commanderd"')
    && !command.includes('0.0.0.0');
  if (!valid) return fail('environment-config', 'install/port/native-loopback invariants do not match');
  pass('environment-config', 'repo-managed native gateway on 127.0.0.1:18791');
}

function checkCargo() {
  const probe = run('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1']);
  if (probe.status !== 0) return fail('cargo-metadata', (probe.stderr || probe.stdout || `exit ${probe.status}`).trim());
  try {
    const metadata = JSON.parse(probe.stdout);
    pass('cargo-metadata', `${metadata.packages?.length ?? 0} workspace packages`);
  } catch (error) {
    fail('cargo-metadata', `invalid cargo metadata: ${error.message}`);
  }
}

function checkDependencies() {
  const lock = path.join(ROOT, 'node_modules/.package-lock.json');
  if (!fs.existsSync(lock)) return fail('node-dependencies', 'node_modules/.package-lock.json missing; run npm ci');
  pass('node-dependencies', 'npm ci state present');
}

function checkBuild() {
  if (!requireBuild) return;
  const binary = path.join(ROOT, 'target/release/commanderd');
  try {
    fs.accessSync(binary, fs.constants.X_OK);
    pass('commanderd-build', binary);
  } catch {
    fail('commanderd-build', `${binary} missing or not executable`);
  }
}

checkNode22();
checkFts5();
checkSanitizedNode();
checkConfig();
checkDependencies();
checkCargo();
checkBuild();

const failed = checks.filter((check) => !check.ok);
for (const check of checks) {
  process.stdout.write(`${check.ok ? 'ok' : 'FAIL'} ${check.name}: ${check.detail}\n`);
}
if (failed.length > 0) {
  process.stderr.write(`Cloud Agent doctor failed: ${failed.length}/${checks.length} checks failed.\n`);
  process.exit(1);
}
process.stdout.write(`Cloud Agent doctor passed: ${checks.length}/${checks.length}.\n`);
