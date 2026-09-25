import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = path.resolve('.');
const SOURCE_SCRIPT = path.join(ROOT, 'deploy/linux/install-openai-ingress.sh');
const SOURCE_UNIT = path.join(ROOT, 'deploy/linux/chefgroep-commander-ingress-openai.service');

function writeExecutable(file, text) {
  fs.writeFileSync(file, text, { mode: 0o755 });
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-ingress-install-'));
  const release = path.join(root, 'release');
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home with "quotes"');
  const archive = path.join(root, 'tunnel-client-runtime-v0.0.14-linux-amd64.zip');
  const log = path.join(root, 'systemctl.log');
  fs.mkdirSync(path.join(release, 'deploy/linux'), { recursive: true });
  fs.mkdirSync(path.join(release, 'packages/ingress-openai-tunnel/src'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, 'unrelated-cwd'), { recursive: true });
  fs.copyFileSync(SOURCE_SCRIPT, path.join(release, 'deploy/linux/install-openai-ingress.sh'));
  fs.copyFileSync(SOURCE_UNIT, path.join(release, 'deploy/linux/chefgroep-commander-ingress-openai.service'));
  fs.chmodSync(path.join(release, 'deploy/linux/install-openai-ingress.sh'), 0o755);
  fs.writeFileSync(archive, 'fixture archive');
  fs.writeFileSync(
    path.join(release, 'packages/ingress-openai-tunnel/src/install-pinned.mjs'),
    'process.stdout.write(JSON.stringify({ applied: true, archive: process.env.TEST_ARCHIVE, artifact: { name: "tunnel-client-runtime-v0.0.14-linux-amd64.zip" } }) + "\\n");\n',
  );
  writeExecutable(
    path.join(bin, 'unzip'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "${'$'}{1:-}" == "-Z1" ]]; then
  [[ "${'$'}{TEST_UNZIP_LIST_FAIL:-0}" != 1 ]] || exit 1
  if [[ "${'$'}{TEST_UNZIP_UNSAFE:-0}" == 1 ]]; then
    printf 'tunnel-client-runtime\\nLICENSE\\n../NOTICE\\ntunnel-client-runtime-v0.0.14-linux-amd64-licenses.txt\\ntunnel-client-runtime-v0.0.14-linux-amd64.spdx.json\\n'
  elif [[ "${'$'}{TEST_UNZIP_UNEXPECTED:-0}" == 1 ]]; then
    printf 'tunnel-client-runtime\\nLICENSE\\nEXTRA\\ntunnel-client-runtime-v0.0.14-linux-amd64-licenses.txt\\ntunnel-client-runtime-v0.0.14-linux-amd64.spdx.json\\n'
  else
    printf 'tunnel-client-runtime\\nLICENSE\\nNOTICE\\ntunnel-client-runtime-v0.0.14-linux-amd64-licenses.txt\\ntunnel-client-runtime-v0.0.14-linux-amd64.spdx.json\\n'
  fi
  exit 0
fi
[[ "${'$'}{TEST_UNZIP_EXTRACT_FAIL:-0}" != 1 ]] || exit 1
DEST="${'$'}{!#}"
printf 'fixture runtime\\n' >"${'$'}DEST/tunnel-client-runtime"
printf 'license\\n' >"${'$'}DEST/LICENSE"
printf 'notice\\n' >"${'$'}DEST/NOTICE"
printf 'licenses\\n' >"${'$'}DEST/tunnel-client-runtime-v0.0.14-linux-amd64-licenses.txt"
printf '{}\\n' >"${'$'}DEST/tunnel-client-runtime-v0.0.14-linux-amd64.spdx.json"
`,
  );
  writeExecutable(
    path.join(bin, 'systemctl'),
    `#!/usr/bin/env bash
printf '%s\\n' "${'$'}*" >>"${'$'}TEST_SYSTEMCTL_LOG"
[[ "${'$'}{TEST_SYSTEMCTL_FAIL:-0}" != 1 ]] || exit 1
`,
  );
  writeExecutable(
    path.join(bin, 'ln'),
    `#!/usr/bin/env bash
if [[ "${'$'}{TEST_LINK_RACE:-0}" == 1 ]]; then
  DEST="${'$'}{!#}"
  printf 'concurrent publisher\\n' >"${'$'}DEST"
  exit 1
fi
exec /bin/ln "${'$'}@"
`,
  );
  return { root, release, bin, home, archive, log, cwd: path.join(root, 'unrelated-cwd') };
}

function run(fixture, extraEnv = {}) {
  const { XDG_CONFIG_HOME, COMMANDER_INSTALL_ROOT, ...cleanEnv } = process.env;
  return spawnSync('bash', [path.join(fixture.release, 'deploy/linux/install-openai-ingress.sh'), '--apply'], {
    cwd: fixture.cwd,
    encoding: 'utf8',
    env: {
      ...cleanEnv,
      HOME: fixture.home,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      TEST_ARCHIVE: fixture.archive,
      TEST_SYSTEMCTL_LOG: fixture.log,
      ...extraEnv,
    },
  });
}

function paths(fixture) {
  const configRoot = path.join(fixture.home, '.config/chefgroep-commander');
  const secretsDir = path.join(configRoot, 'secrets');
  return {
    config: path.join(configRoot, 'ingress-openai.json'),
    binary: path.join(fixture.home, '.local/share/chefgroep-commander/libexec/tunnel-client-runtime'),
    unit: path.join(fixture.home, '.config/systemd/user/chefgroep-commander-ingress-openai.service'),
    secrets: [
      path.join(secretsDir, 'openai-tunnel-id'),
      path.join(secretsDir, 'openai-tunnel-api-key'),
      path.join(secretsDir, 'commander-gateway-bearer'),
    ],
  };
}

test('installer works from an immutable no-git release and unrelated cwd', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  assert.equal(fs.existsSync(path.join(fixture.release, '.git')), false);

  const result = run(fixture);
  assert.equal(result.status, 0, result.stderr);
  const installed = paths(fixture);
  assert.equal(fs.existsSync(installed.binary), true);
  const config = JSON.parse(fs.readFileSync(installed.config, 'utf8'));
  assert.equal(config.adapters[0].binary_path, installed.binary);
  assert.match(config.adapters[0].secrets.tunnel_id_file, /home with "quotes"/);
  assert.equal(fs.statSync(installed.config).mode & 0o777, 0o600);
  for (const secret of installed.secrets) {
    assert.equal(fs.existsSync(secret), true);
    assert.equal(fs.readFileSync(secret, 'utf8'), '');
    assert.equal(fs.statSync(secret).mode & 0o777, 0o600);
  }
  const calls = fs.readFileSync(fixture.log, 'utf8');
  assert.match(calls, /--user daemon-reload/);
  assert.doesNotMatch(calls, /\b(enable|start|restart)\b/);
});

test('installer preserves existing private secret files and rejects unsafe ones before publication', (t) => {
  const secure = makeFixture();
  t.after(() => fs.rmSync(secure.root, { recursive: true, force: true }));
  const securePaths = paths(secure);
  fs.mkdirSync(path.dirname(securePaths.secrets[0]), { recursive: true });
  fs.writeFileSync(securePaths.secrets[0], 'operator-tunnel-id\n', { mode: 0o600 });

  const secureResult = run(secure);
  assert.equal(secureResult.status, 0, secureResult.stderr);
  assert.equal(fs.readFileSync(securePaths.secrets[0], 'utf8'), 'operator-tunnel-id\n');
  assert.equal(fs.statSync(securePaths.secrets[0]).mode & 0o777, 0o600);

  const unsafe = makeFixture();
  t.after(() => fs.rmSync(unsafe.root, { recursive: true, force: true }));
  const unsafePaths = paths(unsafe);
  fs.mkdirSync(path.dirname(unsafePaths.secrets[0]), { recursive: true });
  fs.writeFileSync(unsafePaths.secrets[0], 'operator-tunnel-id\n', { mode: 0o644 });
  fs.chmodSync(unsafePaths.secrets[0], 0o644);
  assert.equal(fs.statSync(unsafePaths.secrets[0]).mode & 0o777, 0o644);

  const unsafeResult = run(unsafe);
  assert.notEqual(unsafeResult.status, 0);
  assert.match(unsafeResult.stderr, /existing ingress secret has unsafe permissions/);
  assert.equal(fs.existsSync(unsafePaths.config), false);
  assert.equal(fs.existsSync(unsafePaths.binary), false);
  assert.equal(fs.readFileSync(unsafePaths.secrets[0], 'utf8'), 'operator-tunnel-id\n');
});

test('installer never overwrites an existing ingress config', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const installed = paths(fixture);
  fs.mkdirSync(path.dirname(installed.config), { recursive: true });
  fs.writeFileSync(installed.config, '{"preserve":true}\n', { mode: 0o600 });

  const result = run(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /incomplete existing ingress install; refusing to overwrite operator state/);
  assert.equal(fs.readFileSync(installed.config, 'utf8'), '{"preserve":true}\n');
  assert.equal(fs.existsSync(installed.binary), false);
});

test('installer never overwrites a differing existing ingress unit', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const installed = paths(fixture);
  fs.mkdirSync(path.dirname(installed.unit), { recursive: true });
  fs.writeFileSync(installed.unit, '[Unit]\nDescription=operator-owned override\n');

  const result = run(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /existing ingress unit differs; refusing to overwrite operator state/);
  assert.equal(fs.readFileSync(installed.unit, 'utf8'), '[Unit]\nDescription=operator-owned override\n');
  assert.equal(fs.existsSync(installed.config), false);
  assert.equal(fs.existsSync(installed.binary), false);
});

test('installer reuses an identical existing ingress unit', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const installed = paths(fixture);
  fs.mkdirSync(path.dirname(installed.unit), { recursive: true });
  fs.copyFileSync(SOURCE_UNIT, installed.unit);
  const before = fs.readFileSync(installed.unit, 'utf8');

  const result = run(fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(installed.unit, 'utf8'), before);
});

test('archive contract or extraction failure leaves no binary or config', (t) => {
  for (const extraEnv of [
    { TEST_UNZIP_LIST_FAIL: '1' },
    { TEST_UNZIP_EXTRACT_FAIL: '1' },
    { TEST_UNZIP_UNSAFE: '1' },
    { TEST_UNZIP_UNEXPECTED: '1' },
  ]) {
    const fixture = makeFixture();
    t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
    const result = run(fixture, extraEnv);
    assert.notEqual(result.status, 0);
    const installed = paths(fixture);
    assert.equal(fs.existsSync(installed.binary), false);
    assert.equal(fs.existsSync(installed.config), false);
  }
});

test('installer rejects unit-incompatible custom roots before writing', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const custom = path.join(fixture.root, 'custom-install');
  const result = run(fixture, { COMMANDER_INSTALL_ROOT: custom });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /COMMANDER_INSTALL_ROOT is unsupported/);
  assert.equal(fs.existsSync(custom), false);
  assert.equal(fs.existsSync(paths(fixture).config), false);
});

test('unit installation failure retains a verified publication for a safe retry', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const first = run(fixture, { TEST_SYSTEMCTL_FAIL: '1' });
  assert.notEqual(first.status, 0);
  const installed = paths(fixture);
  assert.equal(fs.existsSync(installed.binary), true);
  assert.equal(fs.existsSync(installed.config), true);

  const retry = run(fixture);
  assert.equal(retry.status, 0, retry.stderr);
  const calls = fs.readFileSync(fixture.log, 'utf8');
  assert.doesNotMatch(calls, /\b(enable|start|restart)\b/);
});

test('binary publication cannot overwrite a concurrent publisher', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const result = run(fixture, { TEST_LINK_RACE: '1' });
  assert.notEqual(result.status, 0);
  const installed = paths(fixture);
  assert.equal(fs.existsSync(installed.config), false);
  assert.equal(fs.readFileSync(installed.binary, 'utf8'), 'concurrent publisher\n');
});
