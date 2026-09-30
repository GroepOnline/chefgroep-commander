/**
 * ChefGroep Auth (Authentik OIDC) gate for local_action.
 * Uses the gateway resource-server adapter. No issuer is hard-coded.
 * Contract tools stay outside this gate.
 */
import { GatewayAuthenticationError, createOAuthAuthenticator } from '../../gateway/src/oauth.mjs';

const EXECUTE_SCOPES = Object.freeze(['commander:read', 'commander:execute']);

export class ChefAuthError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.name = 'ChefAuthError';
    this.status = status;
  }
}

function present(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/** Fail closed. A partial or contradictory OAuth config does not authenticate anyone. */
export function createChefGroepAuthenticator(source = {}) {
  const resource = present(source.COMMANDER_OAUTH_RESOURCE);
  const authorizationServer = present(source.COMMANDER_OAUTH_AUTHORIZATION_SERVER);
  const plane = present(source.COMMANDER_OAUTH_PLANE);
  if (!resource || !authorizationServer || !plane) return null;

  const jwks = source.COMMANDER_OAUTH_JWKS;
  const jwksUrl = present(source.COMMANDER_OAUTH_JWKS_URL);
  const introspectionUrl = present(source.COMMANDER_OAUTH_INTROSPECTION_URL);
  const serviceToken = present(source.COMMANDER_OAUTH_SERVICE_TOKEN);
  const hasJwks = (jwks && typeof jwks === 'object') || Boolean(jwksUrl);
  const hasIntrospection = Boolean(introspectionUrl || serviceToken);
  if (hasJwks === hasIntrospection) return null;

  try {
    return createOAuthAuthenticator({
      resource,
      authorizationServer,
      plane,
      ...(hasJwks
        ? jwks && typeof jwks === 'object'
          ? { jwks }
          : { jwksUrl }
        : { introspectionUrl, serviceToken }),
      fetchImpl: source.fetchImpl,
      now: source.now,
    });
  } catch {
    return null;
  }
}

export function identityMayExecute(identity) {
  return Array.isArray(identity?.scopes) && EXECUTE_SCOPES.every((scope) => identity.scopes.includes(scope));
}

export async function requireExecuteIdentity(authorizationHeader, source) {
  const authenticator = createChefGroepAuthenticator(source);
  if (!authenticator) throw new ChefAuthError('rejected: ChefGroep Auth required', 401);
  let identity;
  try {
    identity = await authenticator.authenticate(authorizationHeader);
  } catch (error) {
    if (error instanceof GatewayAuthenticationError && error.status === 503) {
      throw new ChefAuthError('rejected: ChefGroep Auth unavailable', 503);
    }
    throw new ChefAuthError('rejected: ChefGroep Auth required', 401);
  }
  if (!identityMayExecute(identity)) {
    throw new ChefAuthError('rejected: ChefGroep Auth execute scope required', 403);
  }
  return identity;
}
