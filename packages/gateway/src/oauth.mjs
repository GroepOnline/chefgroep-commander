import { createHash } from 'node:crypto';

import { GatewayAuthError, normalizeBearerToken } from './auth.mjs';
import {
  ACCESS_TOKEN_JWT_TYPES,
  parseJwt,
  publicKeyFromJwk,
  verifyEs256,
  verifyRs256,
} from './jwt.mjs';

export const OAUTH_SCOPES = Object.freeze(['commander:read', 'commander:execute']);

// RFC 9068 §2.1 defines `at+jwt` and `application/at+jwt` for JWT access tokens.
// Legacy OAuth2/OIDC providers (including Authentik, Keycloak, and older Auth0/Entra ID
// setups) emit `typ: "JWT"` on JWT access tokens, so `jwt` is retained in the default
// allowlist while omitted `typ` and `application/jwt` are rejected. Deployments on
// RFC 9068-only IdPs can pass `allowedJwtTypes: ACCESS_TOKEN_JWT_TYPES` to enforce
// access-token-only `typ` headers.
const DEFAULT_OAUTH_JWT_TYPES = Object.freeze([...ACCESS_TOKEN_JWT_TYPES, 'jwt']);
// Reject OIDC Core 1.0 ID-token-only claims on the access-token path so legacy
// `typ: "JWT"` compatibility cannot admit an ID token replayed as a bearer token.
const OIDC_ID_TOKEN_ONLY_CLAIMS = Object.freeze(['nonce', 'at_hash', 'c_hash', 's_hash']);

function normalizeAllowedJwtTypes(allowedJwtTypes) {
  if (allowedJwtTypes === undefined) return DEFAULT_OAUTH_JWT_TYPES;
  if (!Array.isArray(allowedJwtTypes) || allowedJwtTypes.length === 0) {
    throw new GatewayAuthError('OAuth allowedJwtTypes must be a non-empty array of strings');
  }
  const normalized = [];
  for (const entry of allowedJwtTypes) {
    if (typeof entry !== 'string' || !entry || entry !== entry.trim()) {
      throw new GatewayAuthError('OAuth allowedJwtTypes entries must be non-empty trimmed strings');
    }
    normalized.push(entry.toLowerCase());
  }
  return Object.freeze([...new Set(normalized)]);
}

export class GatewayAuthenticationError extends Error {
  constructor(message, status = 401, code = 'invalid_token') {
    super(message);
    this.name = 'GatewayAuthenticationError';
    this.status = status;
    this.code = code;
  }
}

class UnknownSigningKeyError extends GatewayAuthenticationError {}

function httpsUrl(raw, name) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new GatewayAuthError(`${name} must be an HTTPS URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new GatewayAuthError(
      `${name} must be an HTTPS URL without credentials, query or fragment`
    );
  }
  return url;
}

export function protectedResourceMetadataPaths(resourceHref) {
  const url = new URL(resourceHref);
  const suffix = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  const paths = ['/.well-known/oauth-protected-resource'];
  if (suffix && suffix !== '/') paths.push(`/.well-known/oauth-protected-resource${suffix}`);
  return Object.freeze(paths);
}

export function bearerChallenge({ metadataUrl, code = 'invalid_token', scope = null } = {}) {
  const parts = [];
  if (metadataUrl) parts.push(`resource_metadata="${metadataUrl}"`);
  if (code) parts.push(`error="${code}"`);
  if (scope) parts.push(`scope="${scope}"`);
  return parts.length ? `Bearer ${parts.join(', ')}` : 'Bearer';
}

export async function readBoundedOAuthJson(response) {
  if (!response.body) throw new Error('missing JSON body');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16 * 1024) throw new Error('OAuth response too large');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function identityFromClaims(result, plane) {
  if (
    result?.active !== true ||
    typeof result.sub !== 'string' ||
    !result.sub ||
    result.sub.length > 256 ||
    result.plane !== plane ||
    typeof result.scope !== 'string' ||
    result.scope.length > 4096
  ) {
    throw new GatewayAuthenticationError('unauthorized');
  }
  return Object.freeze({
    kind: 'oauth',
    sub: result.sub,
    plane: result.plane,
    scopes: Object.freeze(result.scope.split(' ').filter(Boolean)),
    expiresAt: result.exp * 1000,
    principal: Object.freeze({
      id: `oauth:${JSON.stringify([result.plane, result.sub])}`,
      kind: 'oauth',
    }),
  });
}

function audienceMatches(aud, resourceHref) {
  return (
    aud === resourceHref || (Array.isArray(aud) && aud.length === 1 && aud[0] === resourceHref)
  );
}

async function loadJwks(options) {
  if (options.jwks && typeof options.jwks === 'object') return options.jwks;
  const jwksUrl = httpsUrl(options.jwksUrl, 'OAuth JWKS URL');
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3000;
  const safeJwksEndpoint = `${jwksUrl.origin}${jwksUrl.pathname}`;
  const response = await fetchImpl(safeJwksEndpoint, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('jwks unavailable');
  }
  return readBoundedOAuthJson(response);
}

function parseOAuthJwt(token, allowedJwtTypes = DEFAULT_OAUTH_JWT_TYPES) {
  let parsed;
  try {
    parsed = parseJwt(token);
  } catch {
    throw new GatewayAuthenticationError('unauthorized');
  }
  if (
    !['RS256', 'ES256'].includes(parsed.header.alg) ||
    typeof parsed.header.typ !== 'string' ||
    !allowedJwtTypes.includes(parsed.header.typ.toLowerCase()) ||
    parsed.header.crit !== undefined ||
    parsed.header.b64 === false ||
    (parsed.header.kid !== undefined &&
      (typeof parsed.header.kid !== 'string' || !parsed.header.kid))
  ) {
    // No critical JOSE extensions, disallowed typ headers, or unencoded JWT payloads
    // are supported. Reject these locally, before any request to the configured key endpoint.
    throw new GatewayAuthenticationError('unauthorized');
  }
  return parsed;
}

function verificationKey(parsed, jwks) {
  const keys = Array.isArray(jwks?.keys)
    ? jwks.keys.filter((key) => key && typeof key === 'object' && !Array.isArray(key))
    : [];
  const identified =
    parsed.header.kid !== undefined ? keys.filter((key) => key.kid === parsed.header.kid) : keys;
  if (parsed.header.kid !== undefined && identified.length === 0) {
    throw new UnknownSigningKeyError('unauthorized');
  }
  const candidates = identified.filter(
    (key) =>
      key.d === undefined &&
      (parsed.header.alg === 'RS256'
        ? key.kty === 'RSA'
        : key.kty === 'EC' && key.crv === 'P-256') &&
      (key.alg === undefined || key.alg === parsed.header.alg) &&
      (key.use === undefined || key.use === 'sig') &&
      (key.key_ops === undefined || (Array.isArray(key.key_ops) && key.key_ops.includes('verify')))
  );
  // Key order must not select authority. Ignore encryption-only keys and refuse
  // ambiguous signing keys instead of accepting whichever appears first.
  if (candidates.length !== 1) {
    throw new GatewayAuthenticationError('unauthorized');
  }
  return candidates[0];
}

function claimsFromJwt(
  token,
  parsed,
  jwks,
  {
    resourceHref,
    issuer,
    plane,
    now,
    allowedJwtTypes = DEFAULT_OAUTH_JWT_TYPES,
    clockSkewSeconds = 30,
  }
) {
  const jwk = verificationKey(parsed, jwks);
  const verifyOptions = { allowedTypes: allowedJwtTypes, allowMissingType: false };
  let verified = false;
  try {
    const key = publicKeyFromJwk(jwk);
    verified =
      parsed.header.alg === 'ES256'
        ? verifyEs256(token, key, verifyOptions)
        : verifyRs256(token, key, verifyOptions);
  } catch {
    throw new GatewayAuthenticationError('unauthorized');
  }
  if (!verified) throw new GatewayAuthenticationError('unauthorized');
  const payload = parsed.payload;
  const exp = payload.exp;
  const nowSeconds = Math.floor(now() / 1000);
  const maxFutureSeconds = nowSeconds + clockSkewSeconds;
  if (
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(maxFutureSeconds) ||
    payload.iss !== issuer ||
    !audienceMatches(payload.aud, resourceHref) ||
    payload.plane !== plane ||
    typeof payload.sub !== 'string' ||
    payload.sub.trim().length === 0 ||
    payload.sub !== payload.sub.trim() ||
    !Number.isSafeInteger(exp) ||
    exp <= nowSeconds ||
    (payload.nbf !== undefined &&
      (!Number.isSafeInteger(payload.nbf) || payload.nbf > maxFutureSeconds)) ||
    (payload.iat !== undefined &&
      (!Number.isSafeInteger(payload.iat) || payload.iat > maxFutureSeconds)) ||
    typeof payload.scope !== 'string' ||
    OIDC_ID_TOKEN_ONLY_CLAIMS.some((claim) => payload[claim] !== undefined)
  ) {
    throw new GatewayAuthenticationError('unauthorized');
  }
  return identityFromClaims(
    {
      active: true,
      sub: payload.sub,
      plane: payload.plane,
      scope: payload.scope,
      aud: resourceHref,
      exp,
    },
    plane
  );
}

/** Optional resource-server adapter. No deployment-specific issuer or secret source. */
export function createOAuthAuthenticator(options) {
  const resource = httpsUrl(options.resource, 'OAuth resource');
  const authorizationServer = httpsUrl(options.authorizationServer, 'OAuth authorization server');
  if (typeof options.plane !== 'string' || !/^[A-Za-z0-9:_-]{1,64}$/.test(options.plane)) {
    throw new GatewayAuthError('OAuth plane must be a non-empty identifier');
  }
  const timeoutMs = options.timeoutMs ?? 3000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    throw new GatewayAuthError('OAuth timeout must be between 1 and 10000 milliseconds');
  }
  const hasIntrospection = options.introspectionUrl != null || options.serviceToken != null;
  const hasJwks = options.jwksUrl != null || options.jwks != null;
  if (hasIntrospection && hasJwks) {
    throw new GatewayAuthError('OAuth cannot combine introspection and JWKS on one authenticator');
  }
  if (!hasIntrospection && !hasJwks) {
    throw new GatewayAuthError('OAuth requires an introspection endpoint or an explicit JWKS URL');
  }
  let introspection = null;
  let serviceToken = null;
  if (hasIntrospection) {
    introspection = httpsUrl(options.introspectionUrl, 'OAuth introspection endpoint');
    serviceToken = normalizeBearerToken(options.serviceToken);
    if (!serviceToken)
      throw new GatewayAuthError('OAuth introspection service credential is required');
  } else if (options.jwksUrl) {
    httpsUrl(options.jwksUrl, 'OAuth JWKS URL');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const introspectionCacheTtlMs = options.introspectionCacheTtlMs ?? 0;
  if (
    !Number.isInteger(introspectionCacheTtlMs) ||
    introspectionCacheTtlMs < 0 ||
    introspectionCacheTtlMs > 60000
  ) {
    throw new GatewayAuthError('OAuth introspection cache TTL must be between 0 and 60000 ms');
  }
  const introspectionNegativeCacheTtlMs = options.introspectionNegativeCacheTtlMs ?? 0;
  if (
    !Number.isInteger(introspectionNegativeCacheTtlMs) ||
    introspectionNegativeCacheTtlMs < 0 ||
    introspectionNegativeCacheTtlMs > 60000
  ) {
    throw new GatewayAuthError('OAuth introspection negative cache TTL must be 0-60000 ms');
  }
  const jwksCacheTtlMs = options.jwksCacheTtlMs ?? 60000;
  if (!Number.isInteger(jwksCacheTtlMs) || jwksCacheTtlMs < 0 || jwksCacheTtlMs > 3600000) {
    throw new GatewayAuthError('OAuth JWKS cache TTL must be between 0 and 3600000 ms');
  }
  const clockSkewSeconds = options.clockSkewSeconds === undefined ? 30 : options.clockSkewSeconds;
  if (!Number.isInteger(clockSkewSeconds) || clockSkewSeconds < 0 || clockSkewSeconds > 300) {
    throw new GatewayAuthError('OAuth clockSkewSeconds must be an integer between 0 and 300');
  }
  const allowedJwtTypes = normalizeAllowedJwtTypes(options.allowedJwtTypes);
  let jwksCache = null;
  let jwksInflight = null;
  let nextEarlyJwksRefresh = 0;
  const refreshJwks = async () => {
    if (!jwksInflight) {
      jwksInflight = loadJwks({ ...options, timeoutMs, fetchImpl }).then((jwks) => {
        if (!jwks || typeof jwks !== 'object' || !Array.isArray(jwks.keys)) {
          throw new Error('invalid JWKS document');
        }
        jwksCache = { jwks, expiresAt: now() + jwksCacheTtlMs };
        return jwks;
      });
    }
    const flight = jwksInflight;
    try {
      return await flight;
    } finally {
      if (jwksInflight === flight) jwksInflight = null;
    }
  };
  const introspectionCache = new Map();
  const introspectionInflight = new Map();
  const introspectRemote = async (token) => {
    let result;
    try {
      const safeIntrospectionEndpoint = `${introspection.origin}${introspection.pathname}`;
      const response = await fetchImpl(safeIntrospectionEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${serviceToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ token, resource: resource.href }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('introspection unavailable');
      }
      result = await readBoundedOAuthJson(response);
    } catch (error) {
      if (error instanceof GatewayAuthenticationError) throw error;
      throw new GatewayAuthenticationError(
        'authentication service unavailable',
        503,
        'temporarily_unavailable'
      );
    }
    if (
      !audienceMatches(result?.aud, resource.href) ||
      !Number.isSafeInteger(result.exp) ||
      result.exp <= Math.floor(now() / 1000)
    ) {
      throw new GatewayAuthenticationError('unauthorized');
    }
    return { identity: identityFromClaims(result, options.plane), exp: result.exp };
  };
  const introspect = (token) => {
    const key = createHash('sha256').update(token).digest('hex');
    if (introspectionCacheTtlMs > 0 || introspectionNegativeCacheTtlMs > 0) {
      const hit = introspectionCache.get(key);
      if (hit && hit.expiresAt > now()) {
        if (hit.unauthorized) throw new GatewayAuthenticationError('unauthorized');
        return Promise.resolve(hit.identity);
      }
    }
    let flight = introspectionInflight.get(key);
    if (!flight) {
      flight = (async () => {
        try {
          const { identity, exp } = await introspectRemote(token);
          if (introspectionCacheTtlMs > 0) {
            introspectionCache.set(key, {
              identity,
              expiresAt: Math.min(now() + introspectionCacheTtlMs, exp * 1000),
            });
          }
          return identity;
        } catch (error) {
          if (
            introspectionNegativeCacheTtlMs > 0 &&
            error instanceof GatewayAuthenticationError &&
            error.status === 401
          ) {
            introspectionCache.set(key, {
              unauthorized: true,
              expiresAt: now() + introspectionNegativeCacheTtlMs,
            });
          }
          throw error;
        } finally {
          introspectionInflight.delete(key);
          const t = now();
          for (const [k, entry] of introspectionCache) {
            if (entry.expiresAt <= t) introspectionCache.delete(k);
          }
          while (introspectionCache.size > 256) {
            introspectionCache.delete(introspectionCache.keys().next().value);
          }
        }
      })();
      introspectionInflight.set(key, flight);
    }
    return flight;
  };
  const metadataPaths = protectedResourceMetadataPaths(resource.href);
  const metadataPath = metadataPaths[metadataPaths.length - 1];
  const metadataUrl = `${resource.origin}${metadataPath}`;
  const metadata = Object.freeze({
    resource: resource.href,
    authorization_servers: [options.authorizationServer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'ChefGroep Commander',
  });
  return Object.freeze({
    metadataPath,
    metadataPaths,
    metadataUrl,
    metadata,
    authorizationServer: authorizationServer.href,
    resource: resource.href,
    mode: hasIntrospection ? 'introspection' : 'jwks',
    challenge(code = 'invalid_token', scope = null) {
      return bearerChallenge({ metadataUrl, code, scope });
    },
    async authenticate(header) {
      // HTTP authentication schemes are case-insensitive; credential bytes are
      // not. Accept RFC 6750 token syntax and its one-or-more ASCII spaces.
      const credentials =
        typeof header === 'string' ? /^Bearer +([A-Za-z0-9._~+\/-]+=*)$/i.exec(header) : null;
      const token =
        credentials && credentials[0].length === header.length && credentials[1].length <= 8192
          ? credentials[1]
          : null;
      if (!token) throw new GatewayAuthenticationError('unauthorized');
      if (hasIntrospection) {
        return introspect(token);
      }
      try {
        const parsed = parseOAuthJwt(token, allowedJwtTypes);
        const cached = jwksCache && jwksCache.expiresAt > now() ? jwksCache : null;
        const jwks = cached ? cached.jwks : await refreshJwks();
        const verify = (keys) =>
          claimsFromJwt(token, parsed, keys, {
            resourceHref: resource.href,
            issuer: options.authorizationServer,
            plane: options.plane,
            now,
            allowedJwtTypes,
            clockSkewSeconds,
          });
        try {
          return verify(jwks);
        } catch (error) {
          if (
            !(error instanceof UnknownSigningKeyError) ||
            !cached ||
            !options.jwksUrl ||
            options.jwks != null
          )
            throw error;
          if (jwksCache !== cached) return verify(jwksCache.jwks);
          // Recover a changed kid before the normal TTL, sharing the request
          // across clients. Arbitrary unknown kids cannot force one fetch each.
          if (!jwksInflight) {
            if (now() < nextEarlyJwksRefresh) throw error;
            nextEarlyJwksRefresh = now() + Math.min(30_000, jwksCacheTtlMs);
          }
          return verify(await refreshJwks());
        }
      } catch (error) {
        if (error instanceof GatewayAuthenticationError) throw error;
        throw new GatewayAuthenticationError(
          'authentication service unavailable',
          503,
          'temporarily_unavailable'
        );
      }
    },
  });
}

// Explicit action contracts mirror the gateway handlers. Never classify by name fragments.
const ACTIONS = Object.freeze({
  'machine.job': { default: 'get', read: ['get', 'list'], execute: ['input', 'cancel'] },
  'machine.lease': { default: 'get', read: ['get'], execute: ['acquire', 'renew', 'release'] },
  'machine.workspace': {
    default: 'identify',
    read: ['identify', 'inspect', 'read', 'list', 'search'],
    execute: ['claim', 'renew', 'assert', 'release', 'patch', 'snapshot', 'revert'],
  },
  'machine.service': {
    default: 'status',
    read: ['status'],
    execute: ['start', 'stop', 'restart', 'enable', 'disable'],
  },
  'machine.task': { default: 'run', read: ['status'], execute: ['run', 'start', 'cancel'] },
});

const READ_ONLY_MCP_METHODS = Object.freeze([
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'notifications/progress',
  'notifications/roots/list_changed',
  'initialized',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'resources/read',
]);

const EXECUTE_CATALOG_TOOLS = Object.freeze([
  'machine.run',
  'target.prepare',
  'target.execute',
  'machine.screenshot',
]);

export function classifyOAuthOperation(message, catalog) {
  if (READ_ONLY_MCP_METHODS.includes(message?.method)) {
    return { status: 'allowed', scopes: ['commander:read'] };
  }
  if (message?.method !== 'tools/call') {
    return { status: 'unknown_method' };
  }
  const tool = catalog.find((entry) => entry.name === message.params?.name);
  if (!tool) {
    return { status: 'unknown_tool' };
  }
  const contract = ACTIONS[tool.name];
  if (contract) {
    const action =
      typeof message.params?.arguments?.action === 'string'
        ? message.params.arguments.action
        : contract.default;
    if (contract.read.includes(action)) {
      return { status: 'allowed', scopes: ['commander:read'] };
    }
    if (contract.execute.includes(action)) {
      return { status: 'allowed', scopes: [...OAUTH_SCOPES] };
    }
    return { status: 'unknown_action' };
  }
  if (tool.annotations?.readOnlyHint === true) {
    return { status: 'allowed', scopes: ['commander:read'] };
  }
  if (EXECUTE_CATALOG_TOOLS.includes(tool.name)) {
    return { status: 'allowed', scopes: [...OAUTH_SCOPES] };
  }
  return { status: 'unclassified_tool' };
}

export function requiredOAuthScopes(message, catalog) {
  const classified = classifyOAuthOperation(message, catalog);
  return classified.status === 'allowed' ? classified.scopes : null;
}

export function sameGatewayIdentity(left, right) {
  return left?.kind === right?.kind && left?.sub === right?.sub && left?.plane === right?.plane;
}
