/**
 * Allowlisted child environment. Never spread process.env (CHE-162 / CHE-164).
 */

export const ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
]);

const STANDARD_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';

export function repairedPathExt() {
  const current = process.env.PATHEXT;
  if (!current) return STANDARD_PATHEXT;
  const exts = current
    .split(';')
    .map((e) => e.trim().toUpperCase())
    .filter(Boolean);
  if (!exts.includes('.EXE')) {
    return [...new Set([...STANDARD_PATHEXT.split(';'), ...exts])].join(';');
  }
  return current;
}

/**
 * Build a child env from the allowlist plus an explicit overlay.
 * Overlay keys are copied as given; they are not a license to inherit secrets.
 */
const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function buildChildEnv(overlay = {}) {
  const entries = new Map();
  for (const key of ENV_ALLOWLIST) {
    if (process.env[key]) entries.set(key, process.env[key]);
  }
  if (overlay && typeof overlay === 'object') {
    for (const [key, value] of Object.entries(overlay)) {
      if (value == null) continue;
      if (!key || FORBIDDEN_ENV_KEYS.has(key) || key.includes('\0') || key.includes('=')) continue;
      entries.set(key, String(value));
    }
  }
  if (!entries.get('TERM')) {
    entries.set('TERM', 'xterm-256color');
  }
  if (process.platform === 'win32') {
    entries.set('PATHEXT', repairedPathExt());
  }
  return Object.fromEntries(entries);
}
