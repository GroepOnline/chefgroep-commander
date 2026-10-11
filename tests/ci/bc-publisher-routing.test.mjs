import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const wrapper = path.join(root, 'deploy/ci-runners/provision-bc-publisher.sh');

function fixture(t, { group, repositories, runners } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-publisher-route-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bootstrapHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'deploy/ci-runners/bootstrap-bc-publisher.sh'))).digest('hex');
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('group.json', group ?? {
    name: 'commander-release-publisher', visibility: 'selected',
    allows_public_repositories: false, restricted_to_workflows: true,
    selected_workflows: [
      'GroepOnline/chefgroep-commander/.github/workflows/release-artifact.yml@refs/heads/main',
      'GroepOnline/chefgroep-commander/.github/workflows/release-publisher-smoke.yml@refs/heads/main',
    ],
  });
  write('repos.json', repositories ?? { total_count: 1, repositories: [{ full_name: 'GroepOnline/chefgroep-commander' }] });
  write('runners-before.json', runners ?? { total_count: 0, runners: [] });
  write('runners-after.json', {
    total_count: 1,
    runners: [{ name: 'bc-edge-1-commander-publisher', status: 'online', labels: [
      { name: 'ARM64' }, { name: 'artifact-builder' }, { name: 'release-publisher' },
      { name: 'commander-publisher-rootless' },
    ] }],
  });
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh
set -eu
case "$*" in
  *registration-token*) touch "$FIXTURE_DIR/token-minted"; printf '%s\\n' 'example-stub-token' ;;
  *runner-groups/16/repositories*) cat "$FIXTURE_DIR/repos.json" ;;
  *runner-groups/16/runners*)
    count=0; [ ! -f "$FIXTURE_DIR/runner-calls" ] || count=$(cat "$FIXTURE_DIR/runner-calls")
    count=$((count + 1)); printf '%s' "$count" > "$FIXTURE_DIR/runner-calls"
    if [ "$count" -ge 2 ]; then cat "$FIXTURE_DIR/runners-after.json"; else cat "$FIXTURE_DIR/runners-before.json"; fi ;;
  *runner-groups/16) cat "$FIXTURE_DIR/group.json" ;;
  *) echo "unexpected gh request: $*" >&2; exit 90 ;;
esac
`);
  fs.chmodSync(gh, 0o755);
  const ssh = path.join(dir, 'ssh');
  fs.writeFileSync(ssh, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$SSH_ARGV_LOG"
case "$*" in
  *'sha256sum /usr/local/lib/chefgroep-commander-publisher/bootstrap-bc-publisher.sh'*) printf '%s  bootstrap\\n' '${bootstrapHash}' ;;
  *'sudo -n bash '*register*) cat > "$SSH_STDIN_CAPTURE" ;;
esac
`);
  fs.chmodSync(ssh, 0o755);
  const env = {
    ...process.env,
    GH_BIN: gh,
    FIXTURE_DIR: dir,
    SSH_ARGV_LOG: path.join(dir, 'ssh-argv'),
    SSH_STDIN_CAPTURE: path.join(dir, 'ssh-stdin'),
    PATH: `${dir}:${process.env.PATH}`,
  };
  return { dir, env };
}

function run(mode, env) {
  return spawnSync('bash', [wrapper, mode], { cwd: root, env, encoding: 'utf8', timeout: 5000 });
}

test('publisher routing fails closed for public, wrong-repository, wrong-workflow and other-runner policy', (t) => {
  const baseGroup = {
    name: 'commander-release-publisher', visibility: 'selected',
    allows_public_repositories: false, restricted_to_workflows: true,
    selected_workflows: [
      'GroepOnline/chefgroep-commander/.github/workflows/release-artifact.yml@refs/heads/main',
      'GroepOnline/chefgroep-commander/.github/workflows/release-publisher-smoke.yml@refs/heads/main',
    ],
  };
  const cases = [
    ['public repositories', { group: { ...baseGroup, allows_public_repositories: true } }],
    ['wrong repository', { repositories: { total_count: 2, repositories: [
      { full_name: 'GroepOnline/chefgroep-commander' }, { full_name: 'attacker/public' },
    ] } }],
    ['wrong workflow', { group: { ...baseGroup, selected_workflows: [
      'attacker/repo/.github/workflows/release.yml@refs/heads/main',
    ] } }],
    ['other runner', { runners: { total_count: 1, runners: [
      { name: 'unexpected-publisher', status: 'online', busy: false },
    ] } }],
    ['busy publisher', { runners: { total_count: 1, runners: [
      { name: 'bc-edge-1-commander-publisher', status: 'online', busy: true },
    ] } }],
    ['duplicate publisher', { runners: { total_count: 2, runners: [
      { name: 'bc-edge-1-commander-publisher', status: 'offline', busy: false },
      { name: 'bc-edge-1-commander-publisher', status: 'offline', busy: false },
    ] } }],
  ];
  for (const [label, options] of cases) {
    const f = fixture(t, options);
    const result = run('register', f.env);
    assert.notEqual(result.status, 0, `${label} unexpectedly passed`);
    assert.match(result.stderr, /publisher group|publisher group policy/);
    assert.equal(fs.existsSync(f.env.SSH_ARGV_LOG), false, `${label} reached SSH`);
    assert.doesNotMatch(result.stdout + result.stderr, /example-stub-token/);
  }
});

test('registration token is streamed to SSH stdin and absent from argv and output', (t) => {
  const f = fixture(t);
  const result = run('register', f.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(f.env.SSH_STDIN_CAPTURE, 'utf8'), 'example-stub-token\n');
  const argv = fs.readFileSync(f.env.SSH_ARGV_LOG, 'utf8');
  assert.doesNotMatch(argv, /example-stub-token/);
  assert.doesNotMatch(result.stdout + result.stderr, /example-stub-token/);
  assert.ok(argv.trim().split(/\s+/).includes("ubuntu@bc-edge-1.tail86a8f2.ts.net"), "SSH target must be the exact expected Tailscale hostname");
});

test('existing publisher reconciliation never mints an unused registration token', (t) => {
  const f = fixture(t, { runners: { total_count: 1, runners: [
    { name: 'bc-edge-1-commander-publisher', status: 'online', busy: false },
  ] } });
  const result = run('register', f.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(f.dir, 'token-minted')), false);
  assert.equal(fs.readFileSync(f.env.SSH_STDIN_CAPTURE, 'utf8'), '');
});
