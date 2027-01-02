#!/usr/bin/env node
import fs from 'node:fs';
import { gitChildEnv } from '../packages/files/src/workspace-guard.js';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { jqSatisfies, parseJqVersion } from './ci-local.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireBuild = process.argv.includes('--build');
const systemHelperPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const sanitizedPath = `${path.dirname(process.execPath)}:${systemHelperPath}`;
const MIN_NODE = { major: 22, minor: 22, patch: 1 };
const checks = [];

function parseNodeVersion(version) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function isSupportedNode(version) {
  const parsed = parseNodeVersion(version);
  if (!parsed || parsed.major !== MIN_NODE.major) return false;
  if (parsed.minor !== MIN_NODE.minor) return parsed.minor > MIN_NODE.minor;
  return parsed.patch >= MIN_NODE.patch;
}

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
  if (!isSupportedNode(process.version)) {
    return fail('node-version', `expected Node 22.22.1+, got ${process.version}`);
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
  const probe = run(
    'node',
    [
      '-e',
      'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)");process.stdout.write(process.version)',
    ],
    {
      env: { PATH: sanitizedPath },
    }
  );
  if (probe.status !== 0) {
    return fail(
      'sanitized-node-fts5',
      (probe.stderr || probe.stdout || `exit ${probe.status}`).trim()
    );
  }
  const version = probe.stdout.trim();
  if (!isSupportedNode(version)) {
    return fail('sanitized-node-fts5', `expected Node 22.22.1+, got ${version}`);
  }
  pass('sanitized-node-fts5', version);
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
  const start = config.start ?? '';
  let gatewayScript = '';
  try {
    gatewayScript = fs.readFileSync(path.join(ROOT, 'scripts/cloud-agent-gateway.sh'), 'utf8');
  } catch (error) {
    return fail('environment-config', error.message);
  }
  const valid =
    config.install === 'bash scripts/cloud-agent-install.sh' &&
    start.includes('PATH="/usr/local/cargo/bin:$PATH"') &&
    start.includes('bash scripts/cloud-agent-install.sh --git-filters-only') &&
    start.includes('node scripts/cloud-agent-doctor.mjs --build') &&
    command === 'bash scripts/cloud-agent-gateway.sh' &&
    gatewayScript.includes('COMMANDER_HOST=127.0.0.1') &&
    gatewayScript.includes('COMMANDER_DEVICE_ID="dev-cloud-$(hostname)"') &&
    gatewayScript.includes('COMMANDER_COMMANDERD_BIN="${PWD}/target/release/commanderd"') &&
    gatewayScript.includes('printenv COMMANDER_MCP_TOKEN') &&
    !gatewayScript.includes('0.0.0.0') &&
    config.ports?.some((item) => item.port === 18791);
  if (!valid)
    return fail('environment-config', 'install/port/native-loopback invariants do not match');
  pass('environment-config', 'repo-managed native gateway on 127.0.0.1:18791');
}

function checkCargo() {
  const probe = run('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1']);
  if (probe.status !== 0)
    return fail('cargo-metadata', (probe.stderr || probe.stdout || `exit ${probe.status}`).trim());
  try {
    const metadata = JSON.parse(probe.stdout);
    pass('cargo-metadata', `${metadata.packages?.length ?? 0} workspace packages`);
  } catch (error) {
    fail('cargo-metadata', `invalid cargo metadata: ${error.message}`);
  }
}

function checkGitFilters() {
  const probe = run('git', ['config', '--null', '--show-scope', '--name-only', '--list'], {
    env: gitChildEnv(),
  });
  if (probe.status !== 0) {
    return fail(
      'git-inspection-filters',
      (probe.stderr || probe.stdout || `exit ${probe.status}`).trim()
    );
  }
  const entries = String(probe.stdout || '')
    .split('\0')
    .filter(Boolean);
  const filters = [];
  for (let index = 0; index + 1 < entries.length; index += 2) {
    const scope = entries[index];
    const key = entries[index + 1];
    if ((scope === 'local' || scope === 'worktree') && /^filter\..*\.(clean|process)$/s.test(key)) {
      filters.push(`${scope}:${key}`);
    }
  }
  if (filters.length > 0) {
    return fail('git-inspection-filters', `repository executable git filters present: ${filters.join(', ')}`);
  }
  pass('git-inspection-filters', 'no repository executable clean/process filters');
}

function checkDependencies() {
  const lock = path.join(ROOT, 'node_modules/.package-lock.json');
  if (!fs.existsSync(lock))
    return fail('node-dependencies', 'node_modules/.package-lock.json missing; run npm ci');
  pass('node-dependencies', 'npm ci state present');
}

function checkJq() {
  const probe = run('jq', ['--version']);
  if (probe.status !== 0) {
    return fail(
      'jq-version',
      'jq >=1.7 required; install pinned tool via: scripts/ci/install-ci-tool.sh jq'
    );
  }
  const raw = String(probe.stdout || '').trim();
  const parsed = parseJqVersion(raw);
  if (!jqSatisfies(parsed)) {
    return fail(
      'jq-version',
      `expected jq >=1.7, got ${raw || 'unknown'}; install pinned tool via: scripts/ci/install-ci-tool.sh jq`
    );
  }
  pass('jq-version', raw);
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
checkGitFilters();
checkDependencies();
checkJq();
checkCargo();
checkBuild();

const failed = checks.filter((check) => !check.ok);
for (const check of checks) {
  process.stdout.write(`${check.ok ? 'ok' : 'FAIL'} ${check.name}: ${check.detail}\n`);
}
if (failed.length > 0) {
  process.stderr.write(
    `Cloud Agent doctor failed: ${failed.length}/${checks.length} checks failed.\n`
  );
  process.exit(1);
}
process.stdout.write(`Cloud Agent doctor passed: ${checks.length}/${checks.length}.\n`);
