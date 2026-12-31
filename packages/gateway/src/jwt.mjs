import crypto from 'node:crypto';

function isStrictBase64Url(part) {
  return typeof part === 'string' && part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part);
}

function decodePart(part, name) {
  if (!isStrictBase64Url(part) || part.length > 8192) {
    throw new Error(`invalid JWT ${name}`);
  }
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`invalid JWT ${name}`);
    }
    return value;
  } catch {
    throw new Error(`invalid JWT ${name}`);
  }
}

export function parseJwt(token) {
  if (typeof token !== 'string' || token.length > 8192) throw new Error('invalid JWT');
  const parts = token.split('.');
  if (parts.length !== 3 || !isStrictBase64Url(parts[2])) throw new Error('invalid JWT');
  return {
    header: decodePart(parts[0], 'header'),
    payload: decodePart(parts[1], 'payload'),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], 'base64url'),
  };
}

export function publicKeyFromJwk(jwk) {
  if (jwk?.kty === 'RSA' && (!jwk.alg || jwk.alg === 'RS256')) {
    return crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
  }
  if (jwk?.kty === 'EC' && jwk.crv === 'P-256' && (!jwk.alg || jwk.alg === 'ES256')) {
    return crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
      format: 'jwk',
    });
  }
  throw new Error('unsupported JWK');
}

export const ACCESS_TOKEN_JWT_TYPES = Object.freeze(['at+jwt', 'application/at+jwt']);
export const DEFAULT_JWT_TYPES = Object.freeze([
  'jwt',
  'application/jwt',
  'at+jwt',
  'application/at+jwt',
]);

const ACCESS_TOKEN_JWT_TYPE_SET = new Set(ACCESS_TOKEN_JWT_TYPES);
const DEFAULT_JWT_TYPE_SET = new Set(DEFAULT_JWT_TYPES);

function resolveAllowedTypeSet(allowedTypes) {
  if (allowedTypes === undefined || allowedTypes === DEFAULT_JWT_TYPES) {
    return DEFAULT_JWT_TYPE_SET;
  }
  if (allowedTypes === ACCESS_TOKEN_JWT_TYPES) {
    return ACCESS_TOKEN_JWT_TYPE_SET;
  }
  if (!Array.isArray(allowedTypes) && !(allowedTypes instanceof Set)) {
    throw new TypeError('allowedTypes must be an array or Set of non-empty strings');
  }
  const normalized = new Set();
  for (const entry of allowedTypes) {
    if (typeof entry !== 'string' || !entry || entry !== entry.trim()) {
      throw new TypeError('allowedTypes entries must be non-empty trimmed strings');
    }
    normalized.add(entry.toLowerCase());
  }
  if (normalized.size === 0) {
    throw new TypeError('allowedTypes must not be empty');
  }
  return normalized;
}

function isAllowedJwtType(typ, options) {
  const allowMissingType = options?.allowMissingType ?? true;
  const allowed = resolveAllowedTypeSet(options?.allowedTypes);
  if (typ === undefined) return allowMissingType === true;
  if (typeof typ !== 'string') return false;
  return allowed.has(typ.toLowerCase());
}

export function verifyRs256(token, key, options) {
  const parsed = parseJwt(token);
  if (parsed.header.alg !== 'RS256' || !isAllowedJwtType(parsed.header.typ, options)) {
    return false;
  }
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parsed.signingInput);
  verifier.end();
  return verifier.verify(key, parsed.signature);
}

export function verifyEs256(token, key, options) {
  const parsed = parseJwt(token);
  if (
    parsed.header.alg !== 'ES256' ||
    !isAllowedJwtType(parsed.header.typ, options) ||
    parsed.signature.length !== 64
  ) {
    return false;
  }
  return crypto.verify(
    'sha256',
    Buffer.from(parsed.signingInput),
    { key, dsaEncoding: 'ieee-p1363' },
    parsed.signature,
  );
}

export function signRs256(payload, privateKey, { kid, header = {} } = {}) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(kid ? { kid } : {}), ...header })).toString(
    'base64url',
  );
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${head}.${body}.${signature}`;
}

export function rsaJwkPair(kid = 'test-key') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    kid,
    privateKey,
    publicKey,
    jwk: { kty: 'RSA', alg: 'RS256', use: 'sig', kid, n: jwk.n, e: jwk.e },
  };
}
