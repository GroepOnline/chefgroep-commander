import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const install = fs.readFileSync('deploy/linux/install-remote.sh', 'utf8');
const doctor = fs.readFileSync('deploy/linux/remote-doctor.sh', 'utf8');

test('remote installer is dry-run by default and uses fleet-ssh', () => {
  assert.match(install, /APPLY=0/);
  assert.match(install, /START_MODE="none"/);
  assert.match(install, /fleet-ssh push-rsync/);
  assert.match(install, /fleet-ssh bash/);
  assert.match(install, /COMMANDER_HOST=127\.0\.0\.1/);
  assert.match(install, /COMMANDER_PORT=\$PORT/);
});

test('remote installer preserves vendor rollback path', () => {
  assert.match(install, /vendor_desktop_commander=untouched/);
  assert.doesNotMatch(install, /systemctl[^\n]*desktop-commander/);
  assert.doesNotMatch(install, /npm[^\n]*@wonderwhy-er/);
  assert.doesNotMatch(install, /mcp\.desktopcommander\.app/);
  assert.doesNotMatch(install, /tailscale funnel|cloudflared tunnel route/i);
});

test('remote canary supports explicit systemd or tmux, never implicit start', () => {
  assert.match(install, /--start\) START_MODE=systemd/);
  assert.match(install, /--tmux\) START_MODE=tmux/);
  assert.match(install, /if \[\[ "\$START_MODE" == systemd \]\]/);
  assert.match(install, /elif \[\[ "\$START_MODE" == tmux \]\]/);
});

test('remote doctor checks first-party health and reports vendor presence', () => {
  assert.match(doctor, /\/healthz/);
  assert.match(doctor, /chefgroep-commander\.service/);
  assert.match(doctor, /commander-canary/);
  assert.match(doctor, /desktop-commander\/dist\/index\.js/);
  assert.match(doctor, /--require-native/);
  assert.match(doctor, /doctor-health\.mjs/);
  assert.match(doctor, /--offline/);
  assert.match(doctor, /listen=/);
});

test('fleet scripts parse with bash', () => {
  for (const script of ['deploy/linux/install-remote.sh', 'deploy/linux/remote-doctor.sh']) {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});
