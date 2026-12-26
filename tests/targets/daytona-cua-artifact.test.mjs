import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const read = (name) =>
  readFileSync(new URL('../../deploy/daytona/' + name, import.meta.url), 'utf8');

test('Daytona CUA Dockerfile is built from an exact base digest and installs full desktop + CDP browser', () => {
  const file = read('Dockerfile');
  assert.match(file, /^FROM node:22-bookworm-slim@sha256:[a-f0-9]{64}$/m);
  for (const pkg of [
    'chromium=',
    'xvfb=',
    'xfce4=',
    'x11vnc=',
    'novnc=',
    'dbus-x11=',
    'xdotool=',
    'scrot=',
  ]) {
    assert.ok(file.includes(pkg), pkg);
  }
  assert.match(file, /^RUN useradd --no-log-init -m -s \/bin\/bash cua-operator/m);
  assert.match(file, /install -d -m 0755 \/opt\/chefgroep\/cua$/m);
  assert.doesNotMatch(
    file,
    /(?:-o\s+cua-operator|-g\s+cua-operator|\bchown\b[^\n]*cua-operator)[^\n]*\/opt\/chefgroep\/cua/
  );
  assert.doesNotMatch(file, /^COPY\s+--chown=/m);
  assert.match(file, /^COPY acceptance\.html \/opt\/chefgroep\/cua\/acceptance\.html$/m);
  assert.match(file, /^RUN chmod 0644 \/opt\/chefgroep\/cua\/acceptance\.html$/m);
  assert.match(file, /^USER cua-operator$/m);
  assert.doesNotMatch(file, /^EXPOSE\s+\d+/m);
  assert.doesNotMatch(file, /--disable-web-security|--remote-debugging-address=0\.0\.0\.0/);
});

test('Daytona CUA runner enforces actual disposable budget and verifies cloud policy before input', () => {
  const run = read('run.sh');
  assert.match(run, /daytona organization use ChefGroep/);
  assert.match(run, /mktemp .*chefgroep-daytona-profile/);
  assert.match(run, /trap 'rm -f "\$profile_file"' EXIT/);
  assert.doesNotMatch(run, /\/tmp\/chefgroep-daytona-profile\.json/);
  assert.match(run, /--cpu 2 --memory 4 --disk 10 --ttl 45 --auto-stop 30 --auto-delete 30/);
  assert.match(run, /x\.get\('public'\) is False/);
  assert.match(run, /autoDestroyAt/);
  assert.match(run, /DAYTONA_PROFILE_VERIFIED/);
  assert.match(run, /mode.*accept/);
  assert.doesNotMatch(run, /\s--public(?:\s|=)/);
  assert.doesNotMatch(run, /DAYTONA_API_KEY|CLOUDFLARE_API_TOKEN/);
});

test('Daytona provision creates only after a paginated inventory proves the name absent', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'daytona-provision-'));
  const bin = path.join(directory, 'bin');
  mkdirSync(bin);
  const log = path.join(directory, 'calls.log');
  const cli = path.join(bin, 'daytona');
  const profile = path.join(directory, 'profile.json');
  const script = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$DAYTONA_TEST_LOG"
case "$1" in
  organization) exit 0 ;;
  info)
    if [ "$(grep -c '^info ' "$DAYTONA_TEST_LOG")" -eq 1 ]; then exit 1; fi
    cat "$DAYTONA_TEST_PROFILE"
    ;;
  list)
    if [ "\${DAYTONA_TEST_LIST_FAIL:-0}" = 1 ]; then exit 1; fi
    if [[ "$*" == *"--cursor next"* ]]; then
      printf '%s' "$DAYTONA_TEST_LIST_PAGE_2"
    else
      printf '%s' "$DAYTONA_TEST_LIST_PAGE_1"
    fi
    ;;
  create) exit 0 ;;
  *) exit 2 ;;
esac
`;
  const makeFixture = (firstPage, secondPage, listFails = false) => {
    writeFileSync(cli, script);
    chmodSync(cli, 0o700);
    writeFileSync(log, '');
    writeFileSync(
      profile,
      JSON.stringify({
        organizationId: 'bb665eb6-91e4-4d31-8e27-e4d6199d07ea',
        public: false,
        sandboxClass: 'container',
        cpu: 2,
        memory: 4,
        disk: 10,
        target: 'eu',
        labels: { owner: 'chefgroep-commander' },
        autoDeleteInterval: 30,
        autoStopInterval: 30,
        autoDestroyAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        createdAt: new Date().toISOString(),
        id: 'test-sandbox',
        buildInfo: { snapshotRef: 'test-snapshot' },
      }),
    );
    return spawnSync('bash', ['deploy/daytona/run.sh', 'provision'], {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        DAYTONA_TEST_LOG: log,
        DAYTONA_TEST_PROFILE: profile,
        DAYTONA_TEST_LIST_PAGE_1: firstPage,
        DAYTONA_TEST_LIST_PAGE_2: secondPage,
        DAYTONA_TEST_LIST_FAIL: listFails ? '1' : '0',
      },
    });
  };

  const firstPage = JSON.stringify({ items: [], nextCursor: 'next' });
  const existing = makeFixture(
    firstPage,
    JSON.stringify({ items: [{ name: 'chef-cua-proof-20261017' }], nextCursor: '' }),
  );
  assert.notEqual(existing.status, 0);
  assert.match(existing.stderr, /absence could not be verified/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /^create /m);

  const absent = makeFixture(
    firstPage,
    JSON.stringify({ items: [], nextCursor: '' }),
  );
  assert.equal(absent.status, 0, absent.stderr);
  assert.match(readFileSync(log, 'utf8'), /^create /m);

  const inventoryFailure = makeFixture(firstPage, '', true);
  assert.notEqual(inventoryFailure.status, 0);
  assert.match(inventoryFailure.stderr, /absence could not be verified/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /^create /m);
});

test('CUA acceptance probes CDP and physical mouse/keyboard, then asserts real UI result', () => {
  const smoke = read('smoke.sh'),
    acceptance = read('acceptance.mjs');
  assert.match(smoke, /Xvfb :99/);
  assert.match(smoke, /-localhost -nopw/);
  assert.match(smoke, /remote-debugging-address=127\.0\.0\.1/);
  assert.match(smoke, /curl -fsS --max-time 3/);
  assert.match(acceptance, /cmd\('click',\s*'1'\)/);
  assert.match(acceptance, /cmd\('type',\s*'--clearmodifiers'/);
  assert.match(acceptance, /CUA VERIFIED CHEFGROEP/);
  assert.match(acceptance, /execFileSync\('scrot',/);
  assert.match(acceptance, /assert\.deepEqual\(status/);
  assert.match(acceptance, /Page\.navigate/);
});
