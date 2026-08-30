import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = fs.readFileSync('deploy/linux/tailscale-serve.sh', 'utf8');

test('Tailscale Serve canary is explicit, private and non-conflicting by default', () => {
  assert.match(script, /APPLY=0/);
  assert.match(script, /HTTPS_PORT=8444/);
  assert.match(script, /http:\/\/127\.0\.0\.1:\$COMMANDER_PORT/);
  assert.match(script, /tailscale serve --bg --yes --https=/);
  assert.doesNotMatch(script, /tailscale funnel/i);
  assert.doesNotMatch(script, /--https=443/);
});

test('Serve change requires a healthy local Commander first', () => {
  assert.match(script, /\/healthz/);
  assert.match(script, /j\.ok!==true/);
  assert.match(script, /funnel=disabled/);
});

test('Serve script parses with bash', () => {
  const result = spawnSync('bash', ['-n', 'deploy/linux/tailscale-serve.sh'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
