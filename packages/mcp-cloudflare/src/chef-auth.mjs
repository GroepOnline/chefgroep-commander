/**
 * ChefGroep Auth (Authentik OIDC) gate for local_action.
 * Uses the gateway resource-server adapter. No issuer is hard-coded.
 * Contract tools stay outside this gate.
 */
import { createHash } from 'node:crypto';
import {
  GatewayAuthenticationError,
  bearerChallenge,
  createOAuthAuthenticator,
} from '../../gateway/src/oauth.mjs';

const EXECUTE_SCOPES = Object.freeze(['commander:read', 'commander:execute']);
const MAX_AUTHENTICATOR_CACHE_SIZE = 32;
const authenticatorCache = new Map();

export class ChefAuthError extends Error {
  constructor(message, status = 401, challenge = null) {
    super(message);
    this.name = 'ChefAuthError';
    this.status = status;
    this.challenge = challenge;
  }
}

function present(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function authenticatorCacheKey(config) {
  try {
    return createHash('sha256').update(JSON.stringify(config)).digest('hex');
  } catch {
    return null;
  }
}

function cacheAuthenticator(key, authenticator) {
  if (authenticatorCache.has(key)) {
    authenticatorCache.delete(key);
  } else if (authenticatorCache.size >= MAX_AUTHENTICATOR_CACHE_SIZE) {
    authenticatorCache.delete(authenticatorCache.keys().next().value);
  }
  authenticatorCache.set(key, authenticator);
}

/** Fail closed. A partial or contradictory OAuth config does not authenticate anyone. */
export function createChefGroepAuthenticator(source = {}) {
  const env = source && typeof source === 'object' ? source : {};
  const resource = present(env.COMMANDER_OAUTH_RESOURCE);
  const authorizationServer = present(env.COMMANDER_OAUTH_AUTHORIZATION_SERVER);
  const plane = present(env.COMMANDER_OAUTH_PLANE);
  if (!resource || !authorizationServer || !plane) return null;

  const jwks = env.COMMANDER_OAUTH_JWKS;
  const jwksUrl = present(env.COMMANDER_OAUTH_JWKS_URL);
  const introspectionUrl = present(env.COMMANDER_OAUTH_INTROSPECTION_URL);
  const serviceToken = present(env.COMMANDER_OAUTH_SERVICE_TOKEN);
  const hasJwksObject = Boolean(jwks && typeof jwks === 'object');
  const hasJwksUrl = Boolean(jwksUrl);
  if (hasJwksObject && hasJwksUrl) return null;
  const hasJwks = hasJwksObject || hasJwksUrl;
  const hasIntrospection = Boolean(introspectionUrl || serviceToken);
  if (hasJwks === hasIntrospection) return null;

  const normalizedConfig = {
    resource,
    authorizationServer,
    plane,
    ...(hasJwks
      ? hasJwksObject
        ? { jwks }
        : { jwksUrl }
      : { introspectionUrl, serviceToken }),
  };

  const cacheable = env.fetchImpl === undefined && env.now === undefined;
  const cacheKey = cacheable ? authenticatorCacheKey(normalizedConfig) : null;
  if (cacheKey && authenticatorCache.has(cacheKey)) {
    const cached = authenticatorCache.get(cacheKey);
    cacheAuthenticator(cacheKey, cached);
    return cached;
  }

  try {
    const authenticator = createOAuthAuthenticator({
      ...normalizedConfig,
      fetchImpl: env.fetchImpl,
      now: env.now,
    });
    if (cacheKey) cacheAuthenticator(cacheKey, authenticator);
    return authenticator;
  } catch {
    return null;
  }
}

export function identityMayExecute(identity) {
  return Array.isArray(identity?.scopes) && EXECUTE_SCOPES.every((scope) => identity.scopes.includes(scope));
}

export async function requireExecuteIdentity(authorizationHeader, source) {
  const authenticator = createChefGroepAuthenticator(source);
  if (!authenticator) {
    throw new ChefAuthError(
      'rejected: ChefGroep Auth required',
      401,
      bearerChallenge({ code: null })
    );
  }
  let identity;
  try {
    identity = await authenticator.authenticate(authorizationHeader);
  } catch (error) {
    if (!(error instanceof GatewayAuthenticationError) || error.status === 503) {
      throw new ChefAuthError('rejected: ChefGroep Auth unavailable', 503);
    }
    throw new ChefAuthError(
      'rejected: ChefGroep Auth required',
      401,
      authenticator.challenge(error.code || 'invalid_token')
    );
  }
  if (!identityMayExecute(identity)) {
    throw new ChefAuthError(
      'rejected: ChefGroep Auth execute scope required',
      403,
      authenticator.challenge('insufficient_scope', EXECUTE_SCOPES.join(' '))
    );
  }
  return identity;
}
