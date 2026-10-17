import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
const read = (name) =>
  readFileSync(new URL('../../deploy/daytona/' + name, import.meta.url), 'utf8');

test('Daytona CUA Dockerfile is built from an exact base digest and installs full desktop + CDP browser', () => {
  const file = read('Dockerfile');
  assert.match(file, /^FROM node:22-bookworm-slim@sha256:[a-f0-9]{64}$/m);
  for (const pkg of [
    'chromium',
    'xvfb',
    'xfce4',
    'x11vnc',
    'novnc',
    'dbus-x11',
    'xdotool',
    'scrot',
  ]) {
    assert.ok(file.includes(pkg), pkg);
  }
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
