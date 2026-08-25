import fs from 'node:fs';

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * Detect kernel isolation features. Never enables them as a host service.
 */
export function detectLinuxIsolation() {
  const linux = process.platform === 'linux';
  const lsm = linux ? readText('/sys/kernel/security/lsm') || readText('/proc/cmdline') || '' : '';
  const status = linux ? readText('/proc/self/status') || '' : '';
  const seccompLine = status.split('\n').find((l) => l.startsWith('Seccomp:'));
  return {
    platform: process.platform,
    linux,
    userNamespace: linux && exists('/proc/self/ns/user'),
    pidNamespace: linux && exists('/proc/self/ns/pid'),
    netNamespace: linux && exists('/proc/self/ns/net'),
    mntNamespace: linux && exists('/proc/self/ns/mnt'),
    cgroupV2: linux && exists('/sys/fs/cgroup/cgroup.controllers'),
    seccompSupported: linux && (exists('/proc/sys/kernel/seccomp') || Boolean(seccompLine)),
    landlockListed: /\blandlock\b/i.test(lsm),
    lsm,
  };
}

/**
 * Opt-in only. Default is a no-op so laptop `joep` never gets Landlock/seccomp/cgroups
 * enabled as a running service. Set COMMANDER_LINUX_SANDBOX=1 to attempt (still no-op
 * until a future commanderd implementation; this JS path never mutates host policy).
 */
export function tryApplyLinuxSandbox({ enabled = process.env.COMMANDER_LINUX_SANDBOX === '1' } = {}) {
  const detected = detectLinuxIsolation();
  if (!enabled) {
    return { applied: false, reason: 'disabled', detected };
  }
  if (!detected.linux) {
    return { applied: false, reason: 'not-linux', detected };
  }
  return {
    applied: false,
    reason: 'js-path-does-not-enable-kernel-sandbox',
    detected,
  };
}
