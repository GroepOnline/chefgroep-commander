#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CURRENT_KINDS = new Set(['symlink', 'directory', 'absent', 'other']);

export function currentKind(installRoot) {
  const current = path.join(installRoot, 'current');
  try {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) return 'symlink';
    if (stat.isDirectory()) return 'directory';
    return 'other';
  } catch (error) {
    if (error && error.code === 'ENOENT') return 'absent';
    return 'other';
  }
}

export function decideServiceScope(facts) {
  const systemFragment = typeof facts.systemFragment === 'string' && facts.systemFragment.startsWith('/')
    ? facts.systemFragment
    : '';
  const userOwned = facts.userActive === 'active' || facts.userEnabled === 'enabled';
  let scope = 'none';
  if (systemFragment && userOwned) scope = 'conflict';
  else if (systemFragment) scope = 'system';
  else if (userOwned) scope = 'user';
  const kind = CURRENT_KINDS.has(facts.currentKind) ? facts.currentKind : 'other';
  const activateAllowed = scope !== 'conflict' && (kind === 'symlink' || kind === 'absent');
  const userStartAllowed = scope === 'user' || scope === 'none';
  return {
    scope,
    currentKind: kind,
    activateAllowed,
    userStartAllowed,
    systemActive: typeof facts.systemActive === 'string' ? facts.systemActive : '',
    userActive: typeof facts.userActive === 'string' ? facts.userActive : '',
  };
}

function systemctl(args) {
  const result = spawnSync('systemctl', args, { encoding: 'utf8', timeout: 5000 });
  return (result.stdout || '').trim().split('\n')[0] || '';
}

function isolatedFacts() {
  const facts = {
    systemFragment: '',
    systemActive: 'inactive',
    systemEnabled: 'disabled',
    userActive: 'inactive',
    userEnabled: 'disabled',
  };
  const fixture = process.env.COMMANDER_SERVICE_SCOPE_FIXTURE;
  if (!fixture) {
    // Fail closed: fabricated all-inactive facts would silently mask the
    // live systemctl conflict gates in install-artifact.sh and rollback.sh.
    console.error('COMMANDER_TEST_ISOLATED=1 requires COMMANDER_SERVICE_SCOPE_FIXTURE; refusing to fabricate service scope facts');
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(fixture);
  } catch {
    console.error('COMMANDER_SERVICE_SCOPE_FIXTURE is not JSON');
    process.exit(1);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error('COMMANDER_SERVICE_SCOPE_FIXTURE must be an object');
    process.exit(1);
  }
  return { ...facts, ...parsed };
}

function liveFacts() {
  const fragmentRaw = systemctl(['show', '-p', 'FragmentPath', '--value', 'chefgroep-commander.service']);
  return {
    systemFragment: fragmentRaw.startsWith('/') ? fragmentRaw : '',
    systemActive: systemctl(['is-active', 'chefgroep-commander.service']) || 'inactive',
    systemEnabled: systemctl(['is-enabled', 'chefgroep-commander.service']) || 'disabled',
    userActive: systemctl(['--user', 'is-active', 'chefgroep-commander.service']) || 'inactive',
    userEnabled: systemctl(['--user', 'is-enabled', 'chefgroep-commander.service']) || 'disabled',
  };
}

function installRootFromArgs(argv) {
  const flag = argv.find((arg) => arg.startsWith('--install-root='));
  if (!flag) {
    console.error('usage: service-scope.mjs --install-root=PATH');
    process.exit(2);
  }
  return flag.slice('--install-root='.length);
}

function printDecision(decision) {
  const lines = [
    `scope=${decision.scope}`,
    `current_kind=${decision.currentKind}`,
    `activate_allowed=${decision.activateAllowed ? 'yes' : 'no'}`,
    `user_start_allowed=${decision.userStartAllowed ? 'yes' : 'no'}`,
    `system_active=${decision.systemActive}`,
    `user_active=${decision.userActive}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const installRoot = installRootFromArgs(process.argv.slice(2));
  const facts = process.env.COMMANDER_TEST_ISOLATED === '1' ? isolatedFacts() : liveFacts();
  printDecision(decideServiceScope({ ...facts, currentKind: currentKind(installRoot) }));
}
