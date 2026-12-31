import assert from 'node:assert/strict';
import test from 'node:test';

import { createOAuthAuthenticator } from '../../packages/gateway/src/oauth.mjs';
import { ACCESS_TOKEN_JWT_TYPES, rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';
import { GatewayAuthError } from '../../packages/gateway/src/auth.mjs';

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

test('RS256 JWKS admits RFC 9068 and legacy jwt typ headers', async () => {
  const pair = rsaJwkPair();
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  for (const typ of ['JWT', 'jwt', 'at+jwt', 'application/at+jwt', 'AT+JWT', 'Application/At+Jwt']) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    const identity = await auth.authenticate(`Bearer ${token}`);
    assert.equal(identity.kind, 'oauth');
    assert.equal(identity.sub, 'alice');
    assert.deepEqual(identity.scopes, ['commander:read', 'commander:execute']);
  }
});

test('RS256 JWKS rejects omitted, application/jwt, disallowed, and malformed typ headers before JWKS egress', async () => {
  const pair = rsaJwkPair();
  let jwksCalls = 0;
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    fetchImpl: async () => {
      jwksCalls += 1;
      return Response.json({ keys: [pair.jwk] });
    },
  });
  for (const typ of [
    undefined,
    'application/jwt',
    'secevent+jwt',
    'dpop+jwt',
    'logout+jwt',
    '',
    ' at+jwt ',
    123,
    {},
  ]) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    await assert.rejects(() => auth.authenticate(`Bearer ${token}`), {
      status: 401,
      code: 'invalid_token',
    });
  }
  assert.equal(jwksCalls, 0);
});

test('RS256 JWKS supports strict RFC 9068 allowedJwtTypes and validates config', async () => {
  const pair = rsaJwkPair();
  const strictAuth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
    allowedJwtTypes: ACCESS_TOKEN_JWT_TYPES,
  });
  for (const typ of ['at+jwt', 'application/at+jwt', 'AT+JWT', 'Application/At+Jwt']) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    const identity = await strictAuth.authenticate(`Bearer ${token}`);
    assert.equal(identity.sub, 'alice');
  }
  for (const typ of [undefined, 'JWT', 'jwt', 'application/jwt']) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header: { typ } });
    await assert.rejects(() => strictAuth.authenticate(`Bearer ${token}`), {
      status: 401,
      code: 'invalid_token',
    });
  }
  for (const invalid of [[], 'at+jwt', [''], [' at+jwt '], [123]]) {
    assert.throws(
      () =>
        createOAuthAuthenticator({
          resource: RESOURCE,
          authorizationServer: ISSUER,
          plane: 'internal',
          jwks: { keys: [pair.jwk] },
          allowedJwtTypes: invalid,
        }),
      GatewayAuthError
    );
  }
});

test('RS256 JWKS rejects OIDC ID-token-shaped claims even with legacy JWT typ', async () => {
  const pair = rsaJwkPair();
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  for (const idTokenClaims of [
    { scope: undefined },
    { nonce: 'oidc-nonce-123' },
    { at_hash: 'access-token-hash' },
    { c_hash: 'code-hash' },
    { s_hash: 'state-hash' },
  ]) {
    const token = signRs256(jwtClaims('alice', idTokenClaims), pair.privateKey, {
      kid: pair.kid,
      header: { typ: 'JWT' },
    });
    await assert.rejects(() => auth.authenticate(`Bearer ${token}`), {
      status: 401,
      code: 'invalid_token',
    });
  }
});
