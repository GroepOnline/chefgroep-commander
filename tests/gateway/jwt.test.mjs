import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  ACCESS_TOKEN_JWT_TYPES,
  parseJwt,
  signRs256,
  rsaJwkPair,
  verifyEs256,
  verifyRs256,
} from '../../packages/gateway/src/jwt.mjs';

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encoded({ alg: 'RS256', typ: 'JWT' });
const payload = encoded({ sub: 'alice' });

const DEFAULT_ALLOWED_TYPES = [undefined, 'JWT', 'jwt', 'application/jwt', 'Application/JWT'];

const ACCESS_TOKEN_TYPES = ['at+jwt', 'application/at+jwt', 'AT+JWT', 'Application/At+Jwt'];

const DISALLOWED_TYPES = [
  ...ACCESS_TOKEN_TYPES,
  'secevent+jwt',
  'dpop+jwt',
  'logout+jwt',
  '',
  ' at+jwt ',
  'at+jwt; charset=utf-8',
  123,
  {},
  null,
  false,
];

function signEs256(claims, privateKey, headerOverrides = {}) {
  const head = encoded({ alg: 'ES256', typ: 'JWT', ...headerOverrides });
  const body = encoded(claims);
  const input = `${head}.${body}`;
  const signature = crypto
    .sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `${input}.${signature}`;
}

test('parseJwt accepts a valid signed JWT', () => {
  const pair = rsaJwkPair();
  const token = signRs256({ sub: 'alice' }, pair.privateKey, { kid: pair.kid });
  assert.equal(parseJwt(token).payload.sub, 'alice');
  assert.equal(verifyRs256(token, pair.publicKey), true);
});

test('parseJwt rejects malformed or empty compact JWT segments', () => {
  for (const token of [
    header + '!.' + payload + '.AA',
    header + '.' + payload + '!.AA',
    header + '.' + payload + '.AA!',
    header + '.' + payload + '.',
  ]) {
    assert.throws(() => parseJwt(token), /invalid JWT/);
  }
});

test('verifyRs256 accepts omitted and generic RFC 7515 typ headers case-insensitively by default', () => {
  const pair = rsaJwkPair();
  for (const typ of DEFAULT_ALLOWED_TYPES) {
    const token = signRs256({ sub: 'alice' }, pair.privateKey, {
      kid: pair.kid,
      header: { typ },
    });
    assert.equal(verifyRs256(token, pair.publicKey), true, `expected typ=${String(typ)} to pass`);
  }
});

test('verifyRs256 rejects access-token, disallowed, padded, empty, and non-string typ headers by default', () => {
  const pair = rsaJwkPair();
  for (const typ of DISALLOWED_TYPES) {
    const token = signRs256({ sub: 'alice' }, pair.privateKey, {
      kid: pair.kid,
      header: { typ },
    });
    assert.equal(
      verifyRs256(token, pair.publicKey),
      false,
      `expected typ=${JSON.stringify(typ)} to fail`
    );
  }
});

test('verifyEs256 accepts omitted and generic RFC 7515 typ headers case-insensitively by default', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  for (const typ of DEFAULT_ALLOWED_TYPES) {
    const token = signEs256({ sub: 'alice' }, privateKey, { typ });
    assert.equal(verifyEs256(token, publicKey), true, `expected typ=${String(typ)} to pass`);
  }
});

test('verifyEs256 rejects access-token, disallowed, padded, empty, and non-string typ headers by default', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  for (const typ of DISALLOWED_TYPES) {
    const token = signEs256({ sub: 'alice' }, privateKey, { typ });
    assert.equal(
      verifyEs256(token, publicKey),
      false,
      `expected typ=${JSON.stringify(typ)} to fail`
    );
  }
});

test('verifyRs256 and verifyEs256 enforce explicit allowedTypes and allowMissingType options', () => {
  const rsPair = rsaJwkPair();
  const ecPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const strictOptions = { allowedTypes: ACCESS_TOKEN_JWT_TYPES, allowMissingType: false };

  for (const typ of ACCESS_TOKEN_TYPES) {
    const rsToken = signRs256({ sub: 'alice' }, rsPair.privateKey, { kid: rsPair.kid, header: { typ } });
    const esToken = signEs256({ sub: 'alice' }, ecPair.privateKey, { typ });
    assert.equal(verifyRs256(rsToken, rsPair.publicKey), false);
    assert.equal(verifyEs256(esToken, ecPair.publicKey), false);
    assert.equal(verifyRs256(rsToken, rsPair.publicKey, strictOptions), true);
    assert.equal(verifyEs256(esToken, ecPair.publicKey, strictOptions), true);
  }

  for (const typ of [undefined, 'JWT', 'jwt', 'application/jwt']) {
    const rsToken = signRs256({ sub: 'alice' }, rsPair.privateKey, { kid: rsPair.kid, header: { typ } });
    const esToken = signEs256({ sub: 'alice' }, ecPair.privateKey, { typ });
    assert.equal(verifyRs256(rsToken, rsPair.publicKey, strictOptions), false);
    assert.equal(verifyEs256(esToken, ecPair.publicKey, strictOptions), false);
  }

  const validToken = signRs256({ sub: 'alice' }, rsPair.privateKey, {
    kid: rsPair.kid,
    header: { typ: 'at+jwt' },
  });
  for (const invalidAllowedTypes of [[], 'at+jwt', [''], [' at+jwt '], [123]]) {
    assert.throws(
      () => verifyRs256(validToken, rsPair.publicKey, { allowedTypes: invalidAllowedTypes }),
      TypeError
    );
  }
});
