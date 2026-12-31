import { SUPPORTED_MCP_PROTOCOL_VERSIONS } from './mcp-version.mjs';
import { OAUTH_SCOPES, protectedResourceMetadataPaths } from './oauth.mjs';

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const SERVER_CARD_PATH = '/.well-known/mcp/server-card.json';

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

function buildServerCardAuthentication({
  endpoint,
  oauth,
  authorizationServer,
  bearerToken,
  authConfigured,
}) {
  if (oauth) {
    const issuer =
      oauth.metadata?.authorization_servers?.[0] ?? oauth.authorizationServer.replace(/\/+$/, '');
    return {
      required: true,
      type: 'oauth2',
      protocol: 'oauth2.1',
      issuer,
      resource: oauth.resource,
      protectedResourceMetadata: oauth.metadataUrl,
      authorizationServerMetadata: `${issuer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`,
      scopesSupported: [...OAUTH_SCOPES],
      bearerMethodsSupported: ['header'],
    };
  }
  if (authorizationServer) {
    const origin = new URL(endpoint).origin;
    const metadataPaths = protectedResourceMetadataPaths(endpoint);
    const metadataPath = metadataPaths[metadataPaths.length - 1];
    return {
      required: Boolean(authConfigured),
      type: 'oauth2',
      protocol: 'oauth2.1',
      issuer: authorizationServer,
      resource: endpoint,
      protectedResourceMetadata: `${origin}${metadataPath}`,
      authorizationServerMetadata: `${authorizationServer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`,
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
  authorizationServer,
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
      endpoint,
      oauth,
      authorizationServer,
      bearerToken,
      authConfigured,
    }),
  };
}

export function handleServerCardRequest(
  req,
  res,
  {
    headers,
    resolveEndpoint,
    releaseIdentity,
    appSurface,
    oauth,
    authorizationServer,
    bearerToken,
    authConfigured,
  }
) {
  if (req.method !== 'GET') {
    res.writeHead(405, {
      ...headers,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Allow: 'GET, OPTIONS',
    });
    res.end(JSON.stringify({ error: 'method not allowed' }));
    return;
  }
  const endpoint = resolveEndpoint();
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
        authorizationServer,
        bearerToken,
        authConfigured,
      })
    )
  );
}
