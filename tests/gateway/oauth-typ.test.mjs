import assert from 'node:assert/strict';
import test from 'node:test';

import { createOAuthAuthenticator } from '../../packages/gateway/src/oauth.mjs';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';

function jwtClaims(sub = 'alice', extra = {}) {
  return {
    iss: ISSUER,
    aud: RESOURCE,
    sub,
    plane: 'internal',
    scope: 'commander:read commander:execute',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...extra,
  };
}

test('RS256 JWKS admits RFC 9068 and case-insensitive JWT typ headers', async () => {
  const pair = rsaJwkPair();
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  for (const typ of [
    undefined,
    'JWT',
    'jwt',
    'application/jwt',
    'at+jwt',
    'application/at+jwt',
    'AT+JWT',
    'Application/At+Jwt',
  ]) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    const identity = await auth.authenticate(`Bearer ${token}`);
    assert.equal(identity.kind, 'oauth');
    assert.equal(identity.sub, 'alice');
    assert.deepEqual(identity.scopes, ['commander:read', 'commander:execute']);
  }
});

test('RS256 JWKS rejects disallowed and malformed JWT typ headers with 401 invalid_token', async () => {
  const pair = rsaJwkPair();
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  for (const typ of ['secevent+jwt', 'dpop+jwt', 'logout+jwt', '', ' at+jwt ', 123, {}]) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    await assert.rejects(() => auth.authenticate(`Bearer ${token}`), {
      status: 401,
      code: 'invalid_token',
    });
  }
});
