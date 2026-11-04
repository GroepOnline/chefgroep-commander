import assert from 'node:assert/strict';
import test from 'node:test';

import { parseJwt, signRs256, rsaJwkPair, verifyRs256 } from '../../packages/gateway/src/jwt.mjs';

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encoded({ alg: 'RS256', typ: 'JWT' });
const payload = encoded({ sub: 'alice' });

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
