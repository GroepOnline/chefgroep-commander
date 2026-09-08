import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const unit = fs.readFileSync('deploy/linux/chefgroep-commander.service', 'utf8');
const ingressUnitPath = 'deploy/linux/chefgroep-commander-ingress-openai.service';
const ingressUnit = fs.readFileSync(ingressUnitPath, 'utf8');
const canary = fs.readFileSync('docs/CANARY.md', 'utf8');
const install = fs.readFileSync('deploy/linux/install-user-service.sh', 'utf8');
const ingressInstall = fs.readFileSync('deploy/linux/install-openai-ingress.sh', 'utf8');
const doctor = fs.readFileSync('deploy/linux/doctor.sh', 'utf8');

test('first-party unit is side-by-side and hardened', () => {
  assert.match(unit, /chefgroep-commander\/current\/packages\/gateway\/src\/cli\.mjs/);
  assert.match(unit, /NoNewPrivileges=true/);
  assert.doesNotMatch(unit, /ProtectKernelModules=true/);
  assert.match(unit, /Restart=on-failure/);
  assert.doesNotMatch(unit, /mcp\.desktopcommander\.app|@wonderwhy-er/);
});

test('installer defaults to loopback canary and never manipulates vendor service', () => {
  assert.match(install, /COMMANDER_HOST=127\.0\.0\.1/);
  assert.match(install, /COMMANDER_PORT=18791/);
  assert.match(install, /vendor_desktop_commander=untouched/);
  assert.match(install, /rewrite-commander-env\.mjs[^\n]*native/);
  assert.match(install, /rewrite-commander-env\.mjs[^\n]*source/);
  assert.doesNotMatch(install, /systemctl[^\n]*desktop-commander/);
});

test('linux deploy scripts parse with bash', () => {
  for (const script of ['deploy/linux/install-user-service.sh', 'deploy/linux/install-openai-ingress.sh', 'deploy/linux/doctor.sh']) {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.match(doctor, /\/healthz/);
  assert.match(doctor, /--require-native/);
  assert.match(doctor, /doctor-health\.mjs/);
  assert.match(doctor, /--offline/);
  assert.match(doctor, /GATE=/);
  assert.match(doctor, /current=/);
  assert.ok(doctor.indexOf('GATE=') < doctor.indexOf("printf 'listen='"));
  assert.ok(doctor.indexOf("printf 'listen='") < doctor.indexOf("printf 'vendor_desktop_commander='"));
});

test('optional openai ingress unit is not the Commander gateway and is not installed by default', () => {
  assert.match(ingressUnit, /ingress-openai-tunnel\/src\/cli\.mjs start/);
  assert.doesNotMatch(ingressUnit, /0\.0\.0\.0/);
  assert.doesNotMatch(ingressUnit, /^EnvironmentFile=/m);
  assert.match(ingressUnit, /^Environment=COMMANDER_INGRESS_CONFIG=%h\/.config\/chefgroep-commander\/ingress-openai\.json$/m);
  assert.doesNotMatch(install, /chefgroep-commander-ingress-openai/);
  assert.match(doctor, /adapter_health_is_not_commander_health/);
  assert.doesNotMatch(unit, /ingress-openai-tunnel/);
  assert.match(ingressUnit, /COMMANDER_INGRESS_CONFIG=.*ingress-openai\.json/);
  assert.match(ingressInstall, /install-pinned\.mjs.*--apply/);
  assert.match(ingressInstall, /unzip -Z1/);
  assert.match(ingressInstall, /fs\.writeFileSync\(temporary/);
  assert.match(ingressInstall, /fs\.linkSync\(temporary, config\)/);
  assert.doesNotMatch(ingressInstall, /systemctl --user (enable|start|restart)/);
  assert.match(ingressInstall, /systemctl --user daemon-reload/);
});

test('OpenAI ingress rollback runbook names the shipped systemd unit', () => {
  const shippedUnitName = path.basename(ingressUnitPath);
  const escapedUnitName = shippedUnitName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  assert.match(canary, new RegExp(`systemctl --user disable --now ${escapedUnitName}`));
  assert.doesNotMatch(canary, /chefgroep-commander-openai-ingress\.service/);
});
