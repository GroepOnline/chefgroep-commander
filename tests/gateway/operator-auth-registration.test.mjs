import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { operatorAuthRegistration, registrationCli } from '../../scripts/operator-auth-registration.mjs';

const DEV = Object.freeze({
  origin: 'https://commander-dev.chefgroep.online',
  issuer: 'https://auth-dev.chefgroep.online',
  resource: 'https://commander-dev.chefgroep.online/mcp',
  clientId: 'https://commander-dev.chefgroep.online/oauth/client.json',
  environment: 'development',
});
const args = Object.entries(DEV).flatMap(([key, value]) => [`--${key === 'clientId' ? 'client-id' : key}`, value]);

test('prepares the exact owner registration body and matching runtime URLs without granting access', () => {
  const plan = operatorAuthRegistration(DEV);
  assert.equal(plan.mutation_performed, false);
  assert.match(plan.validation, /not verified/);
  assert.equal(plan.registration.method, 'POST');
  assert.equal(plan.registration.url, 'https://auth-dev.chefgroep.online/v1/admin/clients');
  assert.deepEqual(plan.registration.body, {
    clientId: DEV.clientId,
    clientName: 'ChefGroep Commander',
    kind: 'interactive',
    redirectUris: ['https://commander-dev.chefgroep.online/app/callback'],
    resourceUrls: [DEV.resource],
    metadataUrl: DEV.clientId,
    mcpProfile: {
      ownerRepo: 'GroepOnline/chefgroep-commander',
      environment: 'development',
      allowedScopes: { [DEV.resource]: ['commander:read'] },
    },
    reason: 'Register the Commander operator web interface',
  });
  assert.equal(plan.commander_env.COMMANDER_OAUTH_INTROSPECTION_URL, `${DEV.issuer}/v1/introspect`);
  assert.equal(plan.commander_env.COMMANDER_OAUTH_TOKEN_URL, `${DEV.issuer}/oauth/token`);
  assert.equal(plan.commander_env.COMMANDER_WEB_CLIENT_ID, DEV.clientId);
  assert.equal(plan.commander_env.COMMANDER_WEB_ACCOUNT_URL, `${DEV.issuer}/account`);
  assert.equal(plan.commander_env.COMMANDER_WEB_CONNECTIONS_URL, `${DEV.issuer}/connections`);
  assert.equal(plan.commander_env.COMMANDER_IDENTITY_PROVIDER_LABEL, 'ChefGroep Auth');
  assert.equal(plan.commander_env.COMMANDER_OAUTH_INTROSPECTION_CACHE_MS, '0');
  assert.equal('COMMANDER_OAUTH_SERVICE_TOKEN_FILE' in plan.commander_env, false);
  assert.equal(plan.required_configuration.auth_service_secret_binding, 'SERVICE_KEY_COMMANDER');
  assert.equal(plan.required_configuration.commander_service_token_file_variable, 'COMMANDER_OAUTH_SERVICE_TOKEN_FILE');
});

test('keeps protocol metadata separate from the strict Auth registration body', () => {
  const plan = operatorAuthRegistration(DEV);
  assert.deepEqual(plan.client_metadata.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(plan.client_metadata.token_endpoint_auth_method, 'none');
  assert.equal('grant_types' in plan.registration.body, false);
  assert.equal('client_secret' in plan.registration.body, false);
  assert.equal('enabled' in plan.registration.body, false);
  assert.equal(plan.registration.body.mcpProfile.allowedScopes[DEV.resource].includes('commander:execute'), false);
  assert.ok(!JSON.stringify(plan).includes('COMMANDER_WEB_REQUIRE_ISSUER'));
});

test('uses explicit deployment values without inferring an environment or rewriting the client identifier', () => {
  const options = {
    origin: 'https://console.example.test',
    issuer: 'https://identity.example.test',
    resource: 'https://api.example.test/mcp',
    clientId: 'https://registry.example.test/clients/operator.json',
    environment: 'development',
  };
  const plan = operatorAuthRegistration(options);
  assert.equal(plan.registration.body.clientId, options.clientId);
  assert.deepEqual(plan.registration.body.redirectUris, ['https://console.example.test/app/callback']);
  assert.deepEqual(plan.registration.body.resourceUrls, [options.resource]);
  assert.deepEqual(plan.registration.body.mcpProfile.allowedScopes, { [options.resource]: ['commander:read'] });
  assert.equal(plan.commander_env.COMMANDER_OAUTH_AUTHORIZATION_SERVER, options.issuer);
  assert.match(plan.validation, /local syntax only/);
});

test('uses an explicit production profile without claiming the live resource exists', () => {
  const plan = operatorAuthRegistration({
    origin: 'https://commander.chefgroep.online',
    issuer: 'https://auth.chefgroep.online',
    resource: 'https://commander.chefgroep.online/mcp',
    clientId: 'https://commander.chefgroep.online/oauth/client.json',
    environment: 'production',
  });
  assert.equal(plan.registration.body.mcpProfile.environment, 'production');
  assert.equal(plan.commander_env.COMMANDER_OAUTH_PLANE, 'internal');
  assert.match(plan.admission_requirements[0], /deployed Auth/);
});

test('rejects unsafe or silently normalized URL inputs before producing a registration', () => {
  for (const field of ['origin', 'issuer', 'resource', 'clientId']) {
    for (const value of [
      'http://host.example.test/mcp',
      'https://user:private@host.example.test/mcp', // allowlist secret:private
      'https://host.example.test/mcp?token=private',
      'https://host.example.test/mcp#',
      'https://host.example.test/mcp?',
      'https://*.example.test/mcp',
      'https://HOST.example.test/mcp',
      'https://host.example.test/a/../mcp',
      'https://host.example.test/mcp\n',
    ]) {
      assert.throws(() => operatorAuthRegistration({ ...DEV, [field]: value }), /canonical HTTPS/);
    }
  }
  for (const field of ['origin', 'issuer']) {
    assert.throws(() => operatorAuthRegistration({ ...DEV, [field]: 'https://host.example.test/path' }), /canonical HTTPS origin/);
    assert.throws(() => operatorAuthRegistration({ ...DEV, [field]: 'https://host.example.test/' }), /canonical HTTPS origin/);
  }
});

test('rejects impersonation of reserved Auth clients and unrecognized environments', () => {
  for (const clientId of [
    'https://chatgpt.com/oauth/client.json',
    'https://chatgpt.com/oauth/codex/client.json',
    'https://status.chefgroep.online/oauth/client.json',
  ]) assert.throws(() => operatorAuthRegistration({ ...DEV, clientId }), /reserved Auth client/);
  for (const environment of ['', 'dev', 'internal', undefined]) {
    assert.throws(() => operatorAuthRegistration({ ...DEV, environment }), /environment/);
  }
});

test('CLI accepts exactly one set of explicit inputs and has no apply or credential option', () => {
  assert.deepEqual(registrationCli(args).plan, operatorAuthRegistration(DEV));
  assert.throws(() => registrationCli([...args, '--issuer', 'https://other.example.test']), /Duplicate option --issuer/);
  assert.throws(() => registrationCli(args.slice(2)), /Missing required option --origin/);
  assert.throws(() => registrationCli([...args, '--apply']), /plan-only/);
  assert.throws(() => registrationCli([...args, '--service-token', 'private-value']), /plan-only/);
  assert.match(registrationCli(['--help']).help, /Makes no HTTP requests/);
});

test('executable emits parseable plan JSON; invalid input emits no partial plan or input secret', () => {
  const entrypoint = new URL('../../scripts/operator-auth-registration.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [entrypoint.pathname, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), operatorAuthRegistration(DEV));
  const bad = spawnSync(process.execPath, [entrypoint.pathname, ...args.slice(2), '--origin', 'https://user:private-value@host.example.test'], { encoding: 'utf8' }); // allowlist secret:private-value
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.ok(!bad.stderr.includes('private-value'));
});
