#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REQUIRED_OPTIONS = ['origin', 'issuer', 'resource', 'client-id', 'environment'];
const BUILTIN_CLIENT_IDS = new Set([
  'https://chatgpt.com/oauth/client.json',
  'https://chatgpt.com/oauth/codex/client.json',
  'https://status.chefgroep.online/oauth/client.json',
]);

export const HELP = `Create a reviewable ChefGroep Auth registration plan for Commander.

Usage:
  node scripts/operator-auth-registration.mjs \\
    --origin <HTTPS browser origin> \\
    --issuer <HTTPS Auth origin> \\
    --resource <exact HTTPS MCP audience> \\
    --client-id <exact HTTPS browser client ID> \\
    --environment <development|production>

Writes JSON to stdout only. Makes no HTTP requests and changes no registration,
credential, configuration, repository or deployment. The output contains the
owner-only POST body and matching nonsecret Commander environment values.

This helper targets ChefGroep Auth's pre-registration contract. A different
OAuth provider may have a different admission API; Commander core remains
provider-independent. See docs/ops/commander-control-center-auth.md.
`;

function httpsUrl(value, name, originOnly = false) {
  if (typeof value !== 'string' || !value || value.length > 2048 ||
      /[\u0000-\u0020\u007f]/u.test(value) || value.includes('?') || value.includes('#') || value.includes('*')) {
    throw new Error(`${name} must be a canonical HTTPS ${originOnly ? 'origin' : 'URL'} without credentials, query or fragment`);
  }
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} must be a canonical HTTPS URL`); }
  if (url.protocol !== 'https:' || url.username || url.password ||
      value !== (originOnly ? url.origin : url.href)) {
    throw new Error(`${name} must be a canonical HTTPS ${originOnly ? 'origin without a trailing slash' : 'URL'} without credentials, query or fragment`);
  }
  return value;
}

/** Pure preparation for Auth's owner-protected API; never an admission itself. */
export function operatorAuthRegistration({ origin, issuer, resource, clientId, environment } = {}) {
  httpsUrl(origin, 'origin', true);
  httpsUrl(issuer, 'issuer', true);
  httpsUrl(resource, 'resource');
  httpsUrl(clientId, 'client-id');
  if (BUILTIN_CLIENT_IDS.has(clientId)) {
    throw new Error('client-id belongs to a reserved Auth client; use the Commander browser client ID');
  }
  if (environment !== 'development' && environment !== 'production') {
    throw new Error('environment must be development or production');
  }
  const redirectUri = `${origin}/app/callback`;
  const scopes = ['commander:read'];
  return {
    schema_version: 1,
    mutation_performed: false,
    validation: 'local syntax only; deployed resource configuration and owner admission are not verified',
    environment,
    registration: {
      method: 'POST',
      url: `${issuer}/v1/admin/clients`,
      body: {
        clientId,
        clientName: 'ChefGroep Commander',
        kind: 'interactive',
        redirectUris: [redirectUri],
        resourceUrls: [resource],
        metadataUrl: clientId,
        mcpProfile: {
          ownerRepo: 'GroepOnline/chefgroep-commander',
          environment,
          allowedScopes: { [resource]: scopes },
        },
        reason: 'Register the Commander operator web interface',
      },
    },
    client_metadata: {
      client_id: clientId,
      client_name: 'ChefGroep Commander',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
    },
    commander_env: {
      COMMANDER_APP_DOMAIN: origin,
      COMMANDER_OAUTH_RESOURCE: resource,
      COMMANDER_OAUTH_AUTHORIZATION_SERVER: issuer,
      COMMANDER_OAUTH_INTROSPECTION_URL: `${issuer}/v1/introspect`,
      COMMANDER_OAUTH_TOKEN_URL: `${issuer}/oauth/token`,
      COMMANDER_OAUTH_PLANE: 'internal',
      COMMANDER_OAUTH_INTROSPECTION_CACHE_MS: '0',
      COMMANDER_WEB_CLIENT_ID: clientId,
      COMMANDER_WEB_ACCOUNT_URL: `${issuer}/account`,
      COMMANDER_WEB_CONNECTIONS_URL: `${issuer}/connections`,
      COMMANDER_IDENTITY_PROVIDER_LABEL: 'ChefGroep Auth',
    },
    required_configuration: {
      auth_resource_binding: { COMMANDER_RESOURCE_URL: resource },
      auth_service_secret_binding: 'SERVICE_KEY_COMMANDER',
      commander_service_token_file_variable: 'COMMANDER_OAUTH_SERVICE_TOKEN_FILE',
    },
    admission_requirements: [
      'Verify the deployed Auth internal plane, environment and exact resource before registration.',
      'Read the existing client registry first; a matching client may already exist.',
      'Registration requires an Auth owner browser session and X-CSRF-Token; bearer authentication is refused.',
      'Provision the matching resource-service secret separately; this plan contains no secret or secret-file value.',
      'The user completes Auth login and consent; registration and client metadata do not grant access.',
    ],
  };
}

export function registrationCli(args) {
  const options = Object.fromEntries(REQUIRED_OPTIONS.map((name) => [name, { type: 'string' }]));
  options.help = { type: 'boolean', short: 'h' };
  let parsed;
  try {
    parsed = parseArgs({ args, options, strict: true, allowPositionals: false, tokens: true });
  } catch {
    throw new Error('Invalid arguments; use --help for the supported plan-only options');
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`Duplicate option --${token.name}`);
    seen.add(token.name);
  }
  if (parsed.values.help) return { help: HELP };
  for (const name of REQUIRED_OPTIONS) {
    if (!parsed.values[name]) throw new Error(`Missing required option --${name}`);
  }
  return { plan: operatorAuthRegistration({
    origin: parsed.values.origin,
    issuer: parsed.values.issuer,
    resource: parsed.values.resource,
    clientId: parsed.values['client-id'],
    environment: parsed.values.environment,
  }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { help, plan } = registrationCli(process.argv.slice(2));
    process.stdout.write(help ?? `${JSON.stringify(plan, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
