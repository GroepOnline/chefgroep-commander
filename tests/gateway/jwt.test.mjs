import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  parseJwt,
  signRs256,
  rsaJwkPair,
  verifyEs256,
  verifyRs256,
} from '../../packages/gateway/src/jwt.mjs';

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encoded({ alg: 'RS256', typ: 'JWT' });
const payload = encoded({ sub: 'alice' });

const ALLOWED_TYPES = [
  undefined,
  'JWT',
  'jwt',
  'application/jwt',
  'at+jwt',
  'application/at+jwt',
  'AT+JWT',
  'Application/At+Jwt',
];

const DISALLOWED_TYPES = [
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

test('verifyRs256 accepts omitted, RFC 7515, and RFC 9068 typ headers case-insensitively', () => {
  const pair = rsaJwkPair();
  for (const typ of ALLOWED_TYPES) {
    const token = signRs256({ sub: 'alice' }, pair.privateKey, {
      kid: pair.kid,
      header: { typ },
    });
    assert.equal(verifyRs256(token, pair.publicKey), true, `expected typ=${String(typ)} to pass`);
  }
});

test('verifyRs256 rejects disallowed, padded, empty, and non-string typ headers', () => {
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

test('verifyEs256 accepts omitted, RFC 7515, and RFC 9068 typ headers case-insensitively', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  for (const typ of ALLOWED_TYPES) {
    const token = signEs256({ sub: 'alice' }, privateKey, { typ });
    assert.equal(verifyEs256(token, publicKey), true, `expected typ=${String(typ)} to pass`);
  }
});

test('verifyEs256 rejects disallowed, padded, empty, and non-string typ headers', () => {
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
