import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';
import {
  createChefGroepAuthenticator,
  identityMayExecute,
  requireExecuteIdentity,
} from '../../packages/mcp-cloudflare/src/chef-auth.mjs';

const resource = 'https://commander.test/mcp';
const issuer = 'https://auth.test';
const base = {
  COMMANDER_OAUTH_RESOURCE: resource,
  COMMANDER_OAUTH_AUTHORIZATION_SERVER: issuer,
  COMMANDER_OAUTH_PLANE: 'internal',
};
const claims = {
  active: true, sub: 'test-operator', plane: 'internal', aud: resource,
  exp: 9999999999, scope: 'commander:read commander:execute',
};
function introspection(fetchImpl) {
  return {
    ...base,
    COMMANDER_OAUTH_INTROSPECTION_URL: `${issuer}/introspect`,
    COMMANDER_OAUTH_SERVICE_TOKEN: 'fixture-service-secret-at-least-32-chars',
    fetchImpl,
  };
}

test('scope checks require exact entries in an array, never substring authority', () => {
  assert.equal(identityMayExecute({ scopes: 'commander:read commander:execute:extra' }), false);
  assert.equal(identityMayExecute({ scopes: ['commander:read', 'commander:execute:extra'] }), false);
  assert.equal(identityMayExecute({ scopes: ['commander:read', 'commander:execute'] }), true);
});

test('missing, partial, invalid and contradictory OAuth configurations fail closed', async () => {
  for (const source of [
    {}, base,
    { ...base, COMMANDER_OAUTH_JWKS: { keys: [] }, COMMANDER_OAUTH_RESOURCE: '' },
    { ...base, COMMANDER_OAUTH_JWKS_URL: 'http://auth.test/keys' },
    { ...base, COMMANDER_OAUTH_INTROSPECTION_URL: `${issuer}/introspect` },
    { ...introspection(), COMMANDER_OAUTH_SERVICE_TOKEN: '' },
    { ...introspection(), COMMANDER_OAUTH_JWKS: { keys: [] } },
    { ...base, COMMANDER_OAUTH_JWKS: { keys: [] }, COMMANDER_OAUTH_JWKS_URL: `${issuer}/jwks` },
  ]) {
    assert.equal(createChefGroepAuthenticator(source), null);
    await assert.rejects(requireExecuteIdentity('Bearer fixture-token', source), { status: 401 });
  }
});

for (const [name, patch, status] of [
  ['revoked', { active: false }, 401],
  ['expired', { exp: 1 }, 401],
  ['wrong audience', { aud: 'https://other.test' }, 401],
  ['wrong plane', { plane: 'public' }, 401],
  ['missing read', { scope: 'commander:execute' }, 403],
  ['read only', { scope: 'commander:read' }, 403],
]) {
  test(`introspection rejects ${name}`, async () => {
    await assert.rejects(requireExecuteIdentity('Bearer fixture-token', introspection(async () =>
      Response.json({ ...claims, ...patch })
    )), { status });
  });
}

test('introspection checks resource and forbids redirect credential forwarding', async () => {
  const identity = await requireExecuteIdentity('Bearer fixture-token', introspection(async (url, options) => {
    assert.equal(url, `${issuer}/introspect`);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { token: 'fixture-token', resource });
    return Response.json(claims);
  }));
  assert.equal(identityMayExecute(identity), true);
});

test('OAuth output is limited to 16 KiB and upstream errors never expose secrets', async () => {
  for (const fetchImpl of [
    async () => Response.json({ ...claims, secret: 's'.repeat(16 * 1024) }),
    async () => { throw new Error('fixture-service-secret-at-least-32-chars fixture-token SECRET_SENTINEL'); },
    async () => new Response('SECRET_SENTINEL', { status: 500 }),
  ]) {
    await assert.rejects(requireExecuteIdentity('Bearer fixture-token', introspection(fetchImpl)), (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.message, 'rejected: ChefGroep Auth unavailable');
      return true;
    });
  }
});

test('OAuth deadline aborts an unresponsive upstream and returns a redacted 503', { timeout: 5000 }, async () => {
  // AbortSignal.timeout is unref'ed; keep this isolated test alive until it fires.
  const keepAlive = setTimeout(() => {}, 4500);
  try {
    await assert.rejects(requireExecuteIdentity('Bearer fixture-token', introspection((_url, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    )), { status: 503, message: 'rejected: ChefGroep Auth unavailable' });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('unexpected verifier errors fail with 503 instead of 401 invalid_token', async () => {
  await assert.rejects(
    requireExecuteIdentity('Bearer fixture-token', {
      ...introspection(async () => Response.json(claims)),
      now: () => {
        throw new TypeError('unexpected verifier clock failure');
      },
    }),
    (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.message, 'rejected: ChefGroep Auth unavailable');
      assert.equal(error.challenge, null);
      return true;
    }
  );
});

test('JWKS mode admits RS256 and ES256 RFC 9068 typ headers and rejects dpop+jwt', async () => {
  const rsPair = rsaJwkPair('worker-rs256');
  const ecPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecJwk = {
    ...ecPair.publicKey.export({ format: 'jwk' }),
    alg: 'ES256',
    use: 'sig',
    kid: 'worker-es256',
  };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwtClaims = {
    iss: issuer,
    aud: resource,
    plane: 'internal',
    sub: 'test-operator',
    scope: 'commander:read commander:execute',
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  const signEs256 = (typ) => {
    const input = `${encode({ alg: 'ES256', kid: ecJwk.kid, typ })}.${encode(jwtClaims)}`;
    const sig = crypto
      .sign('sha256', Buffer.from(input), { key: ecPair.privateKey, dsaEncoding: 'ieee-p1363' })
      .toString('base64url');
    return `${input}.${sig}`;
  };
  const source = { ...base, COMMANDER_OAUTH_JWKS: { keys: [rsPair.jwk, ecJwk] } };

  for (const typ of ['at+jwt', 'application/at+jwt', 'jwt']) {
    const rsToken = signRs256(jwtClaims, rsPair.privateKey, { kid: rsPair.kid, header: { typ } });
    const rsIdentity = await requireExecuteIdentity(`Bearer ${rsToken}`, source);
    assert.equal(rsIdentity.sub, 'test-operator');
    assert.equal(identityMayExecute(rsIdentity), true);

    const esIdentity = await requireExecuteIdentity(`Bearer ${signEs256(typ)}`, source);
    assert.equal(esIdentity.sub, 'test-operator');
    assert.equal(identityMayExecute(esIdentity), true);
  }

  for (const disallowedTyp of [undefined, 'application/jwt', 'dpop+jwt']) {
    const rsDisallowed = signRs256(jwtClaims, rsPair.privateKey, {
      kid: rsPair.kid,
      header: { typ: disallowedTyp },
    });
    await assert.rejects(requireExecuteIdentity(`Bearer ${rsDisallowed}`, source), { status: 401 });
    await assert.rejects(requireExecuteIdentity(`Bearer ${signEs256(disallowedTyp)}`, source), {
      status: 401,
    });
  }
});
