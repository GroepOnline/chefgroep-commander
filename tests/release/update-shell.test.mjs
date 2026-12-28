import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const update = fileURLToPath(new URL('../../deploy/linux/update.sh', import.meta.url));
function run(status, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-update-shell-'));
  try {
    const fakeNode = path.join(dir, 'node');
    fs.writeFileSync(fakeNode, `#!/bin/sh\nif [ "$1" = "-e" ]; then exec ${JSON.stringify(process.execPath)} "$@"; fi\nprintf "%s\\n" "$COMMANDER_FAKE_JSON"\nexit "$COMMANDER_FAKE_STATUS"\n`, { mode: 0o700 });
    return spawnSync('bash', [update, ...args], {
      encoding: 'utf8', timeout: 5000,
      env: { PATH: `${dir}:/usr/bin:/bin`, COMMANDER_FAKE_STATUS: String(status),
        COMMANDER_FAKE_JSON: '{"update_available":true,"assets":{"tarball":{"url":"test"}}}' },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('update --check preserves available JSON and exit 3', () => {
  const r = run(3, ['--check']);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /"update_available":true/);
});
test('update --check preserves unknown JSON and exit 4', () => {
  const r = run(4, ['--check']);
  assert.equal(r.status, 4);
  assert.match(r.stdout, /"update_available":true/);
});

test('update --apply refuses unknown latest release', () => {
  const r = run(4, ['--apply']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /cannot verify latest release/);
});

test('update --apply requires opt-in after available check', () => {
  const r = run(3, ['--apply']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /auto-update disabled/);
});

test('apply downloads pinned asset bytes, checks digest and removes staging (mocked)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-update-apply-'));
  try {
    const shell = path.join(dir, 'update.sh');
    fs.copyFileSync(update, shell);
    fs.writeFileSync(path.join(dir, 'node'),
      `#!/bin/sh\nif [ "$1" = "-e" ]; then exec ${JSON.stringify(process.execPath)} "$@"; fi\nprintf "%s\\n" "$COMMANDER_FAKE_JSON"\nexit 3\n`, { mode: 0o700 });
    const data = 'mock native archive bytes';
    const digest = createHash('sha256').update(data).digest('hex');
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "$COMMANDER_GH_LOG"
if [ "$1" = "attestation" ] && [ "$2" = "verify" ]; then
  if [ -n "\${COMMANDER_ATTEST_STDERR:-}" ]; then
    printf '%s\\n' "\$COMMANDER_ATTEST_STDERR" >&2
  fi
  exit "\${COMMANDER_ATTEST_EXIT:-0}"
fi
for arg in "$@"; do output="$arg"; done
case "$*" in
  *release.tar.gz.sha256*) printf '%s  release.tar.gz\\n' "$COMMANDER_DIGEST" > "$output" ;;
  *release.tar.gz*) printf '%s' "$COMMANDER_ARCHIVE" > "$output" ;;
  *) exit 11 ;;
esac
`, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'install-artifact.sh'),
      '#!/bin/sh\nprintf "%s\\n" "$1" > "$COMMANDER_INSTALL_RECEIPT"\n', { mode: 0o700 });
    const audit = path.join(dir, 'gh-audit');
    const receipt = path.join(dir, 'install-receipt');
    const json = JSON.stringify({ latest_tag: 'v0.2.5', update_available: true, assets: {
      tarball: { name: 'release.tar.gz' }, sidecar: { name: 'release.tar.gz.sha256' },
    } });
    const r = spawnSync('bash', [shell, '--apply', '--confirm'], {
      encoding: 'utf8', timeout: 5000,
      env: { PATH: `${dir}:/usr/bin:/bin`, COMMANDER_FAKE_JSON: json,
        COMMANDER_DIGEST: digest, COMMANDER_ARCHIVE: data,
        COMMANDER_INSTALL_RECEIPT: receipt, COMMANDER_GH_LOG: audit },
    });
    assert.equal(r.status, 0, r.stderr);
    const calls = fs.readFileSync(audit, 'utf8').trim().split('\n');
    assert.equal(calls.length, 3);
    assert.ok(calls.slice(0, 2).every((call) => call.includes('release download v0.2.5')));
    assert.match(calls[0], /-p release\.tar\.gz -O/);
    assert.match(calls[1], /-p release\.tar\.gz\.sha256 -O/);
    assert.match(calls[2], /^attestation verify /);
    assert.match(calls[2], /--repo GroepOnline\/chefgroep-commander/);
    assert.match(calls[2], /--signer-workflow GroepOnline\/chefgroep-commander\/\.github\/workflows\/release-artifact\.yml/);
    assert.match(calls[2], /--cert-oidc-issuer https:\/\/token\.actions\.githubusercontent\.com\/groepteam/);
    const staged = fs.readFileSync(receipt, 'utf8').trim().replace('--artifact=', '');
    assert.equal(fs.existsSync(staged), false, 'staging was not cleaned after install');
    fs.rmSync(receipt);
    fs.writeFileSync(audit, '');
    const unattested = spawnSync('bash', [shell, '--apply', '--confirm'], {
      encoding: 'utf8', timeout: 5000,
      env: { PATH: `${dir}:/usr/bin:/bin`, COMMANDER_FAKE_JSON: json,
        COMMANDER_DIGEST: digest, COMMANDER_ARCHIVE: data, COMMANDER_ATTEST_EXIT: '1',
        COMMANDER_ATTEST_STDERR: 'verifier-diagnostic-stderr-marker',
        COMMANDER_INSTALL_RECEIPT: receipt, COMMANDER_GH_LOG: audit },
    });
    assert.equal(unattested.status, 1);
    assert.match(unattested.stderr, /attestation verification failed/);
    assert.doesNotMatch(unattested.stderr, /verifier-diagnostic-stderr-marker/);
    assert.doesNotMatch(unattested.stdout, /verifier-diagnostic-stderr-marker/);
    assert.equal(fs.existsSync(receipt), false, 'installer invoked on unattested artifact');
    const unattestedStage = fs.readFileSync(audit, 'utf8').match(/-O (\S+)\/release\.tar\.gz/)[1];
    assert.equal(fs.existsSync(unattestedStage), false, 'staging survived attestation failure');
    fs.writeFileSync(audit, '');
    const tampered = spawnSync('bash', [shell, '--apply', '--confirm'], {
      encoding: 'utf8', timeout: 5000,
      env: { PATH: `${dir}:/usr/bin:/bin`, COMMANDER_FAKE_JSON: json,
        COMMANDER_DIGEST: '0'.repeat(64), COMMANDER_ARCHIVE: data,
        COMMANDER_INSTALL_RECEIPT: receipt, COMMANDER_GH_LOG: audit },
    });
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /sha256 mismatch/);
    assert.equal(fs.existsSync(receipt), false, 'installer invoked on tampered artifact');
    const tamperedStage = fs.readFileSync(audit, 'utf8').match(/-O (\S+)\/release\.tar\.gz/)[1];
    assert.equal(fs.existsSync(tamperedStage), false, 'staging survived digest failure');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
