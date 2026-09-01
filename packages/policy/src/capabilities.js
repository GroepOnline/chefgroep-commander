import path from 'node:path';
import { PolicyDeniedError } from './errors.js';

export const POLICY_CLASSES = Object.freeze(['sandboxed', 'trusted']);

export const CAPABILITY_KINDS = Object.freeze([
  'fs.read',
  'fs.write',
  'process.exec',
  'process.shell',
  'network.egress',
  'secrets.use',
  'system.service',
  'screen.capture',
]);

export function parseCapability(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new PolicyDeniedError('empty capability');
  const colon = text.indexOf(':');
  if (colon === -1) {
    if (!CAPABILITY_KINDS.includes(text)) {
      throw new PolicyDeniedError(`unknown capability ${text}`);
    }
    return { raw: text, kind: text, qualifier: null };
  }
  const kind = text.slice(0, colon);
  const qualifier = text.slice(colon + 1);
  if (!CAPABILITY_KINDS.includes(kind)) {
    throw new PolicyDeniedError(`unknown capability kind ${kind}`);
  }
  return { raw: text, kind, qualifier };
}

export function pathCoveredBy(targetPath, prefix) {
  if (prefix === '/') return true;
  if (!prefix) return false;
  const target = path.resolve(targetPath);
  const base = path.resolve(prefix.endsWith('/**') ? prefix.slice(0, -3) : prefix);
  return target === base || target.startsWith(base + path.sep);
}

export function rejectTrustedOnlyForClass(parsed, policyClass) {
  if (policyClass === 'trusted') return;
  const q = parsed.qualifier;
  if (parsed.kind === 'fs.read' && q === '/') {
    throw new PolicyDeniedError(
      'fs.read:/ requires trusted class; sandboxed cannot world-open the filesystem',
      { capability: parsed.raw },
    );
  }
  if (parsed.kind === 'fs.write' && q === '/') {
    throw new PolicyDeniedError(
      'fs.write:/ requires trusted class; sandboxed cannot world-open the filesystem',
      { capability: parsed.raw },
    );
  }
  if (parsed.kind === 'process.exec' && q === 'trusted') {
    throw new PolicyDeniedError('process.exec:trusted requires trusted class', { capability: parsed.raw });
  }
  if (parsed.kind === 'network.egress' && q && q !== 'none') {
    throw new PolicyDeniedError('sandboxed class may only have network.egress:none', {
      capability: parsed.raw,
    });
  }
  if (parsed.kind === 'secrets.use') {
    throw new PolicyDeniedError('secrets.use requires trusted class', { capability: parsed.raw });
  }
  if (parsed.kind === 'system.service') {
    throw new PolicyDeniedError('system.service requires trusted class', { capability: parsed.raw });
  }
  if (parsed.kind === 'screen.capture') {
    throw new PolicyDeniedError('screen.capture requires trusted class', { capability: parsed.raw });
  }
}

export function capabilitiesFromAllowlist(dirs) {
  const out = [];
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (!dir || dir === '/') continue;
    const abs = path.resolve(dir);
    out.push(`fs.read:${abs}`);
    out.push(`fs.write:${abs}`);
  }
  return out;
}
