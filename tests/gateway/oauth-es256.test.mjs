import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import { createOAuthAuthenticator } from '../../packages/gateway/src/oauth.mjs';

const issuer = 'https://identity.example';
const resource = 'https://commander.example/mcp';
const plane = 'internal';
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  alg: 'ES256',
  use: 'sig',
  kid: 'test-es256',
};
const defaults = () => ({
  iss: issuer,
  aud: resource,
  plane,
  sub: 'alice',
  scope: 'commander:read commander:execute',
  exp: Math.floor(Date.now() / 1000) + 1800,
});
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function sign(claims = {}, header = {}) {
  const input = [
    encode({ typ: 'JWT', alg: 'ES256', kid: jwk.kid, ...header }),
    encode({ ...defaults(), ...claims }),
  ].join('.');
  const sig = crypto.sign('sha256', Buffer.from(input), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return input + '.' + sig.toString('base64url');
}

function makeAuth(overrides = {}) {
  return createOAuthAuthenticator({
    resource,
    authorizationServer: issuer,
    plane,
    jwks: { keys: [jwk] },
    ...overrides,
  });
}

test('JWKS admits a real P-256 ES256 JWT for the exact issuer, audience, plane, scope and expiry', async () => {
  const identity = await makeAuth().authenticate('Bearer ' + sign());
  assert.equal(identity.kind, 'oauth');
  assert.equal(identity.sub, 'alice');
  assert.equal(identity.plane, plane);
  assert.deepEqual(identity.scopes, ['commander:read', 'commander:execute']);
});

test('ES256 JWKS denies wrong issuer, audience, plane, expired token and wrong key id', async (t) => {
  const auth = makeAuth();
  const invalid = [
    sign({ iss: 'https://other.example' }),
    sign({ aud: 'https://other.example/mcp' }),
    sign({ plane: 'other' }),
    sign({ exp: Math.floor(Date.now() / 1000) - 60 }),
    sign({}, { kid: 'unknown' }),
    sign({ nbf: Math.floor(Date.now() / 1000) + 60 }),
  ];
  for (const token of invalid) {
    await t.test('invalid claims or key id', async () => {
      await assert.rejects(() => auth.authenticate('Bearer ' + token), { status: 401 });
    });
  }
});

test('ES256 JWKS rejects altered signatures and RSA algorithm confusion', async () => {
  const auth = makeAuth();
  const valid = sign();
  const [h, p, s] = valid.split('.');
  const tampered = [h, p, (s[0] === 'A' ? 'B' : 'A') + s.slice(1)].join('.');
  await assert.rejects(() => auth.authenticate('Bearer ' + tampered), { status: 401 });
  await assert.rejects(() => auth.authenticate('Bearer ' + sign({}, { alg: 'RS256' })), { status: 401 });
});

test('ES256 JWKS admits RFC 9068 and case-insensitive typ headers and rejects disallowed typ values', async () => {
  const auth = makeAuth();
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
    const identity = await auth.authenticate('Bearer ' + sign({}, { typ }));
    assert.equal(identity.kind, 'oauth');
    assert.equal(identity.sub, 'alice');
  }
  for (const typ of ['secevent+jwt', 'dpop+jwt', 'logout+jwt', '', ' at+jwt ', 123, {}]) {
    await assert.rejects(() => auth.authenticate('Bearer ' + sign({}, { typ })), {
      status: 401,
      code: 'invalid_token',
    });
  }
});
