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

export function bearerAuthorized(header, configuredToken) {
  if (!configuredToken) return true;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const supplied = header.slice('Bearer '.length).trim();
  if (!supplied) return false;
  const expectedBuffer = Buffer.from(configuredToken);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}
