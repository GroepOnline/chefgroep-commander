import { SUPPORTED_MCP_PROTOCOL_VERSIONS } from './mcp-version.mjs';
import { OAUTH_SCOPES } from './oauth.mjs';

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const SERVER_CARD_PATH = '/.well-known/mcp/server-card.json';

function stripTrailingSlashes(value) {
  const text = String(value);
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

export function gatewayCapabilities(appSurface) {
  return {
    tools: { listChanged: false },
    ...(appSurface
      ? {
          resources: { listChanged: false },
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: [MCP_APP_MIME_TYPE],
            },
          },
        }
      : {}),
  };
}

function buildServerCardAuthentication({ oauth, bearerToken, authConfigured }) {
  if (oauth) {
    const issuer =
      oauth.metadata?.authorization_servers?.[0] ?? stripTrailingSlashes(oauth.authorizationServer);
    return {
      required: true,
      type: 'oauth2',
      protocol: 'oauth2.1',
      issuer,
      resource: oauth.resource,
      protectedResourceMetadata: oauth.metadataUrl,
      authorizationServerMetadata: `${stripTrailingSlashes(issuer)}/.well-known/oauth-authorization-server`,
      scopesSupported: [...OAUTH_SCOPES],
      bearerMethodsSupported: ['header'],
    };
  }
  if (bearerToken || authConfigured) {
    return {
      required: true,
      type: 'bearer',
      bearerMethodsSupported: ['header'],
    };
  }
  return {
    required: false,
    type: 'none',
  };
}

export function buildGatewayServerCard({
  endpoint,
  releaseIdentity,
  appSurface,
  oauth,
  bearerToken,
  authConfigured,
}) {
  return {
    schemaVersion: '1.0',
    serverInfo: {
      name: 'chefgroep-commander-gateway',
      version: releaseIdentity?.version ?? '0.0.0',
    },
    title: 'ChefGroep Commander',
    description:
      'ChefGroep Commander MCP gateway for policy-governed device inspection, workspace transactions, and bounded task execution.',
    endpoint,
    transport: 'streamable-http',
    supportedProtocolVersions: [...SUPPORTED_MCP_PROTOCOL_VERSIONS],
    capabilities: gatewayCapabilities(appSurface),
    authentication: buildServerCardAuthentication({
      oauth,
      bearerToken,
      authConfigured,
    }),
  };
}

export function handleServerCardRequest(
  req,
  res,
  { headers, resolveEndpoint, releaseIdentity, appSurface, oauth, bearerToken, authConfigured }
) {
  if (req.method !== 'GET') {
    res.writeHead(405, {
      ...headers,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Allow: 'GET',
    });
    res.end(JSON.stringify({ error: 'method not allowed' }));
    return;
  }
  const endpoint = oauth?.resource || resolveEndpoint?.();
  if (!endpoint) {
    res.writeHead(400, {
      ...headers,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ error: 'invalid host' }));
    return;
  }
  res.writeHead(200, {
    ...headers,
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(
    JSON.stringify(
      buildGatewayServerCard({
        endpoint,
        releaseIdentity,
        appSurface,
        oauth,
        bearerToken,
        authConfigured,
      })
    )
  );
}
