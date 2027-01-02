import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const envPath = path.join(ROOT, '.cursor/environment.json');
const installPath = path.join(ROOT, 'scripts/cloud-agent-install.sh');
const doctorPath = path.join(ROOT, 'scripts/cloud-agent-doctor.mjs');
const gatewayPath = path.join(ROOT, 'scripts/cloud-agent-gateway.sh');

const config = JSON.parse(fs.readFileSync(envPath, 'utf8'));
const install = fs.readFileSync(installPath, 'utf8');
const gateway = fs.readFileSync(gatewayPath, 'utf8');

test('Cursor environment is repo-managed and boots the native gateway loopback-only', () => {
  assert.equal(config.install, 'bash scripts/cloud-agent-install.sh');
  assert.equal(
    config.start,
    'export PATH="/usr/local/cargo/bin:$PATH"; bash scripts/cloud-agent-install.sh --git-filters-only; node scripts/cloud-agent-doctor.mjs --build'
  );
  assert.deepEqual(config.ports, [{ name: 'commander-gateway', port: 18791 }]);
  assert.equal(config.terminals?.length, 1);
  const terminal = config.terminals[0];
  assert.equal(terminal.name, 'commander-gateway');
  assert.equal(terminal.command, 'bash scripts/cloud-agent-gateway.sh');
  assert.doesNotMatch(terminal.command, /COMMANDER_MCP_TOKEN/);
  assert.match(gateway, /COMMANDER_HOST=127\.0\.0\.1/);
  assert.match(gateway, /COMMANDER_PORT=18791/);
  assert.match(gateway, /COMMANDER_DEVICE_ID="dev-cloud-\$\(hostname\)"/);
  assert.match(gateway, /COMMANDER_COMMANDERD_BIN="\$\{PWD\}\/target\/release\/commanderd"/);
  assert.doesNotMatch(gateway, /0\.0\.0\.0/);
});

test('Cloud install stays on Node 22 and keeps the helper runtime repo-scoped', () => {
  assert.doesNotMatch(install, /nvm install --lts/);
  assert.match(install, /nvm install 22/);
  assert.match(install, /node22-bin/);
  assert.match(install, /sanitized_node_has_fts5/);
  assert.match(install, /ERROR: runtime-qualified helper PATH node .*SQLite FTS5/);
  assert.doesNotMatch(install, /\/usr\/local\/bin\/\$name/);
});

test('Devin blueprint keeps the Node 22 lane repo-scoped', () => {
  const blueprint = fs.readFileSync(path.join(ROOT, '.devin/blueprint.yaml'), 'utf8');
  assert.match(blueprint, /node22-bin/);
  assert.match(blueprint, /--node-only/);
  assert.doesNotMatch(blueprint, /\.local\/bin\/node/);
  assert.doesNotMatch(blueprint, /hostedtoolcache\/node\/\*\/x64\/bin/);
  assert.doesNotMatch(blueprint, /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
});

test('Cloud install validates repository Git filters without requiring host system config writes', () => {
  assert.match(install, /assert_safe_repository_git_filters/);
  assert.match(install, /--git-filters-only/);
  assert.match(install, /--show-scope --name-only --list/);
  assert.match(install, /local\|worktree/);
  assert.doesNotMatch(install, /git config --system --unset-all/);
  const doctor = fs.readFileSync(doctorPath, 'utf8');
  assert.match(doctor, /git-inspection-filters/);
  assert.match(doctor, /--show-scope/);
});

test('git filter gate passes global LFS and fails closed on repository filters', (t) => {
  for (const scope of ['global', 'local']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `commander-filter-${scope}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.copyFileSync(installPath, path.join(root, 'scripts/cloud-agent-install.sh'));
    fs.chmodSync(path.join(root, 'scripts/cloud-agent-install.sh'), 0o755);
    assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
    const home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, 'xdg'), { recursive: true });
    const env = { PATH: process.env.PATH ?? '', HOME: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
    if (scope === 'global') {
      fs.writeFileSync(path.join(home, '.gitconfig'), '[filter "lfs"]\n  clean = git-lfs clean -- %f\n  process = git-lfs filter-process\n');
    } else {
      assert.equal(spawnSync('git', ['-C', root, 'config', 'filter.lfs.clean', 'cat'], { env }).status, 0);
    }
    const result = spawnSync('bash', [path.join(root, 'scripts/cloud-agent-install.sh'), '--git-filters-only'], { env, encoding: 'utf8' });
    assert.equal(result.status, scope === 'global' ? 0 : 1, `${scope}: ${result.stderr}${result.stdout}`);
  }
});

test('Cloud doctor enforces engines.node 22.22.1+ on ambient and runtime-qualified helper PATH', () => {
  const doctor = fs.readFileSync(doctorPath, 'utf8');
  assert.match(doctor, /expected Node 22\.22\.1\+/);
  assert.match(doctor, /path\.dirname\(process\.execPath\)/);
  assert.doesNotMatch(doctor, /22\.13\+/);
});

test('Cloud install runs a first-party doctor after preparing the native binary', () => {
  assert.equal(fs.existsSync(doctorPath), true);
  assert.match(install, /node scripts\/cloud-agent-doctor\.mjs --build/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts?.['doctor:cloud-agent'], 'node scripts/cloud-agent-doctor.mjs --build');
});

test('Project MCP config is first-party-only and vendor-independent', () => {
  const mcpPath = path.join(ROOT, '.cursor/mcp.json');
  const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  const servers = mcp.mcpServers ?? {};
  assert.deepEqual(Object.keys(servers).sort(), ['chefgroep-commander']);
  assert.equal(servers['chefgroep-commander']?.url, 'http://127.0.0.1:18791/mcp');
  assert.match(
    servers['chefgroep-commander']?.headers?.Authorization ?? '',
    /Bearer \$\{env:COMMANDER_MCP_TOKEN\}/
  );
  const raw = fs.readFileSync(mcpPath, 'utf8');
  assert.doesNotMatch(raw, /desktopcommander|wonderwhy|DESKTOP_COMMANDER_REMOTE_TOKEN/i);
  assert.doesNotMatch(raw, /Bearer\s+[A-Za-z0-9._-]{16,}/);
});

test('Cloud install bootstraps portable CE skills and optional ChefGroep meta-skills', () => {
  assert.match(install, /scripts\/sync-ce-portable-skills\.sh/);
  assert.match(install, /scripts\/sync-chefgroep-skills\.sh/);
  const ceSync = fs.readFileSync(path.join(ROOT, 'scripts/sync-ce-portable-skills.sh'), 'utf8');
  assert.match(ceSync, /EveryInc\/compound-engineering-plugin/);
  assert.match(ceSync, /\.agents\/skills/);
  assert.match(
    ceSync,
    /rev-parse HEAD/,
    'pin checkout must verify HEAD == PIN instead of falling back to a branch tip'
  );
  assert.ok(ceSync.includes('== "${PIN}"'), 'pin checkout must compare HEAD with PIN');
  assert.doesNotMatch(ceSync, /cursor-grok-/);
  const chefSync = fs.readFileSync(path.join(ROOT, 'scripts/sync-chefgroep-skills.sh'), 'utf8');
  assert.match(chefSync, /CHEFGROEP_SKILLS_REPO/);
  assert.match(chefSync, /skip: set CHEFGROEP_SKILLS_REPO/);
  assert.doesNotMatch(install, /CHEFGROEP_SKILLS_REPO=github.com\//);
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, '.cursor/settings.json'), 'utf8'));
  assert.equal(settings.plugins?.['compound-engineering']?.enabled, false);
  assert.equal(settings.enabledPlugins?.['chefgroep-identity@chefgroep-operators'], true);
  assert.equal(settings.enabledPlugins?.['chef-identity-plane@chefgroep'], undefined);
  assert.equal(fs.existsSync(path.join(ROOT, '.cursor/skills/chefgroep-arena/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(ROOT, '.cursor/skills/chefgroep-arena/PROMOTION.md')), true);
  assert.equal(
    fs.existsSync(path.join(ROOT, '.cursor/skills/verify-chefgroep-commander/SKILL.md')),
    true
  );
});

test('portable CE skill sync fails closed when HEAD differs from PIN', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-sync-pin-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const stub = path.join(bin, 'git');
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env bash
set -e
case " $* " in
  *" clone "*) mkdir -p "$HOME/.cache/compound-engineering-plugin/.git" "$HOME/.cache/compound-engineering-plugin/skills/ce-one" "$HOME/.cache/compound-engineering-plugin/skills/lfg" ;;
  *" rev-parse HEAD "*) echo 0000000000000000000000000000000000000000 ;;
  *) exit 0 ;;
esac
`,
    { mode: 0o700 }
  );
  try {
    const result = spawnSync('bash', [path.join(ROOT, 'scripts/sync-ce-portable-skills.sh')], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });
    assert.notEqual(result.status, 0, 'a mismatched HEAD must fail the install');
    assert.match(result.stderr, /HEAD is not the pinned commit/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Gateway terminal wires opt-in bearer auth from COMMANDER_MCP_TOKEN', () => {
  const command = config.terminals?.[0]?.command ?? '';
  // Keep the secret out of environment.json so Cursor cannot pre-expand an
  // empty token into `if [ -n ]; then` (true in bash) and write a zero-byte file.
  assert.equal(command, 'bash scripts/cloud-agent-gateway.sh');
  assert.match(gateway, /printenv COMMANDER_MCP_TOKEN/);
  assert.match(gateway, /COMMANDER_BEARER_TOKEN_FILE=/);
  assert.match(gateway, /COMMANDER_MCP_TOKEN is set but invalid/);
  assert.match(gateway, /exit 1/);
  assert.match(gateway, /rm -f "\$\{HOME\}\/\.commander\/gateway\.token"/);
});

test('Devin blueprint and cloud-agent-install.sh bootstrap jq via pinned install-ci-tool.sh', () => {
  const blueprint = fs.readFileSync(path.join(ROOT, '.devin/blueprint.yaml'), 'utf8');
  assert.match(
    blueprint,
    /COMMANDER_CI_BIN_DIR="\$tools_bin" bash scripts\/ci\/install-ci-tool\.sh jq/
  );
  assert.doesNotMatch(blueprint, /jq-linux-amd64/);
  assert.doesNotMatch(blueprint, /curl[^\n]*jqlang\/jq/);
  assert.match(
    blueprint,
    /node22-bin:\$HOME\/\.local\/share\/chefgroep-commander\/tools-bin:\$PATH/
  );
  assert.match(blueprint, /export PATH="\$lane:\$tools_bin:\$PATH"/);

  assert.match(
    install,
    /COMMANDER_CI_BIN_DIR="\$tools_bin" bash scripts\/ci\/install-ci-tool\.sh jq/
  );
  assert.doesNotMatch(install, /jq-linux-amd64/);
  assert.doesNotMatch(install, /curl[^\n]*jqlang\/jq/);
  assert.ok(
    install.indexOf('--node-only') < install.indexOf('scripts/ci/install-ci-tool.sh jq'),
    'jq bootstrap must run after the --node-only early exit'
  );
  assert.match(install, /ln -sf "\$jq_source" "\$shim_dir\/jq"/);
});

test('Cloud doctor rejects missing or older jq and accepts jq >= 1.7', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-doctor-jq-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const emptyBin = path.join(tempRoot, 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });
  const missingResult = spawnSync(process.execPath, [doctorPath], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: emptyBin,
    },
  });
  assert.equal(missingResult.status, 1);
  assert.match(
    missingResult.stdout,
    /FAIL jq-version: .*scripts\/ci\/install-ci-tool\.sh jq/
  );

  const oldBin = path.join(tempRoot, 'old-bin');
  fs.mkdirSync(oldBin, { recursive: true });
  fs.writeFileSync(path.join(oldBin, 'jq'), '#!/bin/sh\necho jq-1.6\n', { mode: 0o755 });
  const oldResult = spawnSync(process.execPath, [doctorPath], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${oldBin}${path.delimiter}${process.env.PATH ?? ''}`,
    },
  });
  assert.equal(oldResult.status, 1);
  assert.match(
    oldResult.stdout,
    /FAIL jq-version: .*jq-1\.6.*scripts\/ci\/install-ci-tool\.sh jq/
  );

  const goodBin = path.join(tempRoot, 'good-bin');
  fs.mkdirSync(goodBin, { recursive: true });
  fs.writeFileSync(path.join(goodBin, 'jq'), '#!/bin/sh\necho jq-1.7.1\n', { mode: 0o755 });
  const goodResult = spawnSync(process.execPath, [doctorPath], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${goodBin}${path.delimiter}${process.env.PATH ?? ''}`,
    },
  });
  assert.match(goodResult.stdout, /ok jq-version: jq-1\.7\.1/);
});
