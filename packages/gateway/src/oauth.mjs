import { GatewayAuthError, normalizeBearerToken } from './auth.mjs';

export const OAUTH_SCOPES = Object.freeze(['commander:read', 'commander:execute']);

export class GatewayAuthenticationError extends Error {
  constructor(message, status = 401, code = 'invalid_token') {
    super(message);
    this.name = 'GatewayAuthenticationError';
    this.status = status;
    this.code = code;
  }
}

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

async function boundedJson(response) {
  if (!response.body) throw new Error('missing introspection body');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16 * 1024) throw new Error('introspection response too large');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Optional resource-server adapter. No deployment-specific issuer or secret source. */
export function createOAuthAuthenticator(options) {
  const resource = httpsUrl(options.resource, 'OAuth resource');
  httpsUrl(options.authorizationServer, 'OAuth authorization server');
  const introspection = httpsUrl(options.introspectionUrl, 'OAuth introspection endpoint');
  if (typeof options.plane !== 'string' || !/^[A-Za-z0-9:_-]{1,64}$/.test(options.plane)) {
    throw new GatewayAuthError('OAuth plane must be a non-empty identifier');
  }
  const serviceToken = normalizeBearerToken(options.serviceToken);
  if (!serviceToken)
    throw new GatewayAuthError('OAuth introspection service credential is required');
  const timeoutMs = options.timeoutMs ?? 3000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    throw new GatewayAuthError('OAuth timeout must be between 1 and 10000 milliseconds');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname === '/' ? '' : resource.pathname}`;
  const metadataUrl = `${resource.origin}${metadataPath}`;
  return Object.freeze({
    metadataPath,
    metadataUrl,
    metadata: Object.freeze({
      resource: resource.href,
      authorization_servers: [options.authorizationServer],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ['header'],
    }),
    challenge(code = 'invalid_token', scope = null) {
      return `Bearer resource_metadata="${metadataUrl}", error="${code}"${scope ? `, scope="${scope}"` : ''}`;
    },
    async authenticate(header) {
      const token =
        typeof header === 'string' ? /^Bearer ([^\s]{1,8192})$/.exec(header)?.[1] : null;
      if (!token) throw new GatewayAuthenticationError('unauthorized');
      let result;
      try {
        const response = await fetchImpl(introspection.href, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            // codeql-ignore[js/file-access-to-http] - serviceToken is a configuration parameter, not file data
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
        result = await boundedJson(response);
      } catch {
        throw new GatewayAuthenticationError(
          'authentication service unavailable',
          503,
          'temporarily_unavailable'
        );
      }
      if (
        result?.active !== true ||
        typeof result.sub !== 'string' ||
        !result.sub ||
        result.sub.length > 256 ||
        result.plane !== options.plane ||
        result.aud !== resource.href ||
        !Number.isSafeInteger(result.exp) ||
        result.exp <= Math.floor(now() / 1000) ||
        typeof result.scope !== 'string' ||
        result.scope.length > 4096
      )
        throw new GatewayAuthenticationError('unauthorized');
      return Object.freeze({
        kind: 'oauth',
        sub: result.sub,
        plane: result.plane,
        scopes: Object.freeze(result.scope.split(' ').filter(Boolean)),
        principal: Object.freeze({
          id: `oauth:${JSON.stringify([result.plane, result.sub])}`,
          kind: 'oauth',
        }),
      });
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

export function requiredOAuthScopes(message, catalog) {
  if (
    [
      'initialize',
      'notifications/initialized',
      'initialized',
      'ping',
      'tools/list',
      'resources/list',
      'resources/templates/list',
      'resources/read',
    ].includes(message?.method)
  )
    return ['commander:read'];
  if (message?.method !== 'tools/call') return null;
  const tool = catalog.find((entry) => entry.name === message.params?.name);
  if (!tool) return null;
  const contract = ACTIONS[tool.name];
  if (contract) {
    const action =
      typeof message.params?.arguments?.action === 'string'
        ? message.params.arguments.action
        : contract.default;
    if (contract.read.includes(action)) return ['commander:read'];
    if (contract.execute.includes(action)) return [...OAUTH_SCOPES];
    return null;
  }
  if (tool.annotations?.readOnlyHint === true) return ['commander:read'];
  if (['machine.run', 'target.prepare', 'machine.screenshot'].includes(tool.name))
    return [...OAUTH_SCOPES];
  return null;
}

export function sameGatewayIdentity(left, right) {
  return left?.kind === right?.kind && left?.sub === right?.sub && left?.plane === right?.plane;
}
