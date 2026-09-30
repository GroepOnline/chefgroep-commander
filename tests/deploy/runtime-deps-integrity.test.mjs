import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const driver = fileURLToPath(new URL('./fixtures/runtime-deps-driver.sh', import.meta.url));

test('uncached builds install independently despite a poisoned reusable dependency tree', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-deps-integrity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const cache = path.join(root, 'cache');
  const installs = path.join(root, 'installs');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh
if [ "$1" = "-v" ]; then
  printf 'fixture-npm\\n'
  exit 0
fi
[ "$1" = "ci" ] || exit 2
prefix=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--prefix" ]; then
    shift
    prefix="$1"
  fi
  shift
done
[ -n "$prefix" ] || exit 2
mkdir -p "$prefix/node_modules"
printf 'clean' > "$prefix/node_modules/payload"
printf 'install\\n' >> "$INSTALL_LOG"
`, { mode: 0o755 });

  function install(name, reuse) {
    const prefix = path.join(root, name);
    fs.mkdirSync(prefix);
    fs.writeFileSync(path.join(prefix, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
    fs.writeFileSync(path.join(prefix, 'package-lock.json'), '{"lockfileVersion":3}');
    const result = spawnSync('/bin/bash', [driver, prefix], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        HOME: root,
        PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        COMMANDER_RUNTIME_DEPS_CACHE: reuse ? cache : '0',
        INSTALL_LOG: installs,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(path.join(prefix, 'node_modules/payload'), 'utf8');
  }

  assert.equal(install('seed', true), 'clean');
  const cachedTree = fs.readdirSync(cache, { withFileTypes: true }).find((entry) => entry.isDirectory());
  assert.ok(cachedTree);
  fs.writeFileSync(path.join(cache, cachedTree.name, 'node_modules/payload'), 'poisoned');
  assert.equal(install('reused', true), 'poisoned');
  assert.equal(fs.readFileSync(installs, 'utf8').trim().split('\n').length, 1);
  assert.equal(install('independent-a', false), 'clean');
  assert.equal(install('independent-b', false), 'clean');
  assert.equal(fs.readFileSync(installs, 'utf8').trim().split('\n').length, 3);
  assert.equal(fs.readFileSync(path.join(cache, cachedTree.name, 'node_modules/payload'), 'utf8'), 'poisoned');
});
