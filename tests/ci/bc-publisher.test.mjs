import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = path.join(root, 'deploy/ci-runners/bootstrap-bc-publisher.sh');
const source = fs.readFileSync(script, 'utf8');

test('BC publisher bootstrap is pinned to its verified ARM64 host and official package set', () => {
  assert.match(source, /hostname -s\)" = bc-edge-1/);
  assert.match(source, /uname -m\)" = aarch64/);
  assert.match(source, /VERSION_ID:-\}" = 24\.04/);
  assert.match(source, /docker-ce=\$DOCKER_VERSION/);
  assert.match(source, /docker-ce-cli=\$DOCKER_VERSION/);
  assert.match(source, /docker-ce-rootless-extras=\$DOCKER_VERSION/);
  assert.match(source, /containerd\.io=\$CONTAINERD_VERSION/);
  assert.match(source, /docker-buildx-plugin=\$BUILDX_VERSION/);
  assert.match(source, /DOCKER_VERSION='5:29\.9\.0-1~ubuntu\.24\.04~noble'/);
  assert.match(source, /BUILDX_VERSION='0\.38\.0-1~ubuntu\.24\.04~noble'/);
  assert.match(source, /CONTAINERD_VERSION='2\.4\.1-2~ubuntu\.24\.04~noble'/);
  assert.match(source, /DOCKER_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88/);
  assert.match(source, /RUNNER_SHA256=9b1dc70626422526e3c94767cf024896beb15da5342a3f4819bf2feac13e0393/);
  assert.match(source, /QEMU_DEB_SHA256=b98c7b86ae9c69d0a28e834f2d8e1d1edb57e9ed355cfb5eae4e72c7eef73b37/);
  assert.match(source, /QEMU_BINARY_SHA256=9ec48b0f4e6faa448204baca4a0761f3527bb8d48a422f23f582c6bc81090558/);
  assert.doesNotMatch(source, /download\.docker\.com\/linux\/static|docker\.io|apt-get\s+dist-upgrade/);
});

test('publisher stays isolated, rootless, resource-bounded, and fail-closed', () => {
  for (const group of ['sudo', 'docker', 'lxd', 'adm', 'admin', 'wheel']) {
    assert.match(source, new RegExp(`\\b${group}\\b`));
  }
  assert.match(source, /chmod 0700 "\$HOME_DIR"/);
  assert.match(source, /CPUQuota=60%/);
  assert.match(source, /MemoryMax=3G/);
  assert.match(source, /TasksMax=1536/);
  assert.match(source, /CPUQuotaPerSecUSec --value\)" = 600ms/);
  assert.match(source, /MemoryMax --value\)" = 3221225472/);
  assert.match(source, /TasksMax --value\)" = 1536/);
  assert.match(source, /uid >= 1000/);
  assert.match(source, /private primary group/);
  assert.match(source, /DOCKER_HOST=unix:\/\/\$runtime_dir\/docker\.sock/);
  assert.match(source, /stat -c %a "\$runtime_dir"\)" = 700/);
  assert.match(source, /socket_group.*USER_NAME/);
  assert.match(source, /grep -q rootless/);
  assert.match(source, /flags:\/ \{ print \$2 \}/);
  assert.match(source, /\*F\*/);
  assert.match(source, /ProtectSystem=strict/);
  assert.match(source, /ProtectHome=tmpfs/);
  assert.match(source, /ReadWritePaths=\$HOME_DIR\n/);
  assert.match(source, /BindPaths=\$HOME_DIR \/run\/user\/\$uid/);
  assert.match(source, /ExecStartPost=\/usr\/bin\/chmod 0600/);
  assert.match(source, /NoNewPrivileges=true/);
  assert.match(source, /CapabilityBoundingSet=/);
  assert.match(source, /systemctl mask docker\.service docker\.socket containerd\.service/);
  assert.match(source, /systemctl is-active --quiet "\$unit"/);
  assert.match(source, /profile rootlesskit \/usr\/bin\/rootlesskit/);
  assert.match(source, /apparmor_parser -r \/etc\/apparmor\.d\/rootlesskit/);
  assert.match(source, /ACTIONS_RUNNER_INPUT_TOKEN/);
  assert.match(source, /cd "\$1"; IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN/);
  assert.match(source, /registration token must be provided on stdin/);
  assert.doesNotMatch(source, /sysctl\s+-w|kernel\.unprivileged_userns_clone=1/);
  assert.doesNotMatch(source, /--replace|--token\s/);
});

test('bootstrap syntax is valid and phases refuse an unprivileged caller', (t) => {
  const syntax = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  if (process.getuid?.() === 0) {
    t.skip('never execute a root-side bootstrap from its test');
    return;
  }
  for (const phase of ['prepare', 'register']) {
    const result = spawnSync('bash', [script, phase], { encoding: 'utf8', timeout: 3000 });
    assert.equal(result.status, 1, `${phase}: ${result.stderr}`);
    assert.match(result.stderr, /must run as root/);
    assert.doesNotMatch(result.stderr, /token/i);
  }
});

test('reconciliation never grants root writes through publisher-owned home descendants', () => {
  assert.match(source, /RUNNER_ENV=\/etc\/chefgroep-commander-publisher\/runner\.env/);
  assert.match(source, /EnvironmentFile=\$RUNNER_ENV/);
  assert.match(source, /runuser -u "\$USER_NAME" -- install -d -m 0700 "\$HOME_DIR\/bin" "\$HOME_DIR\/runtime"/);
  assert.match(source, /runuser -u "\$USER_NAME" -- bash -c '.*cat > "\$1"/);
  assert.match(source, /cat "\$archive" \| runuser -u "\$USER_NAME" -- tar -xzf - -C "\$RUNNER_DIR"/);
  assert.match(source, /runuser -u "\$USER_NAME" -- chmod 0600 "\$RUNNER_DIR\/\$credential"/);
  assert.doesNotMatch(source, /chown -R|cat > "\$HOME_DIR\/|cat > "\$dropin\/|tar -xzf "\$archive" -C "\$RUNNER_DIR"/);
});
