import crypto from 'node:crypto';

export class GatewayAuthError extends Error {
  constructor(message, code = 'AUTH_CONFIG_ERROR') {
    super(message);
    this.name = 'GatewayAuthError';
    this.code = code;
  }
}

export function normalizeBearerToken(raw) {
  if (raw == null) return null;
  const token = String(raw).trim();
  if (!token) throw new GatewayAuthError('bearer token must not be empty');
  if (token.length < 24) throw new GatewayAuthError('bearer token must be at least 24 characters');
  if (/\s/.test(token)) throw new GatewayAuthError('bearer token must not contain whitespace');
  return token;
}

/** Empty and whitespace-only material is not a configured bearer. */
export function configuredBearerToken(raw) {
  if (raw == null) return null;
  const token = String(raw).trim();
  return token || null;
}

/** Token-file contents. Blank files are unset; any other contents must be a valid bearer. */
export function bearerFromTokenFile(contents) {
  if (contents == null) return null;
  if (!String(contents).trim()) return null;
  return normalizeBearerToken(contents);
}

export function bearerAuthorized(header, configuredToken) {
  if (!configuredToken) return true;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const supplied = header.slice('Bearer '.length).trim();
  if (!supplied) return false;
  const expected = crypto.createHash('sha256').update(String(configuredToken), 'utf8').digest();
  const actual = crypto.createHash('sha256').update(supplied, 'utf8').digest();
  return crypto.timingSafeEqual(expected, actual);
}
