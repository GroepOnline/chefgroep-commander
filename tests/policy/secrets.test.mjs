import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';
import {
  Policy,
  PolicyDeniedError,
  SecretBroker,
  looksLikeSecretKey,
  redactSecrets,
  stripUngrantedSecrets,
} from '../../packages/policy/src/index.js';

async function withJob(fn, policy) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'che-166-sec-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    return await fn({ supervisor, session, device_id, cwd });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('CHEF_FAKE_SERVICE_TOKEN in process.env never reaches children', async () => {
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  try {
    await withJob(async ({ supervisor, session, device_id }) => {
      const { result } = await supervisor.run({
        device_id,
        session_id: session.session_id,
        executable: process.execPath,
        args: ['-e', "process.stdout.write(process.env.CHEF_FAKE_SERVICE_TOKEN ?? 'ABSENT')"],
        wait: 'exit',
        timeoutMs: 5000,
      });
      assert.equal(result.status, 'exited');
      assert.equal(result.stdout, 'ABSENT');
    }, Policy.trusted());
  } finally {
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
  }
});

test('overlay cannot sneak CHEF_FAKE_SERVICE_TOKEN without secrets.use', async () => {
  await withJob(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-e', "process.stdout.write(process.env.CHEF_FAKE_SERVICE_TOKEN ?? 'ABSENT')"],
      envOverlay: { CHEF_FAKE_SERVICE_TOKEN: 'sneak' },
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.stdout, 'ABSENT');
  }, Policy.trusted());
});

test('named secret injects only with capability, TTL, and redacts in helper', async () => {
  let now = 1_000_000;
  const broker = new SecretBroker({
    now: () => now,
    resolve: (name) => {
      if (name !== 'demo') return null;
      if (now >= 1_000_050) return null;
      return { value: 'ttl-secret-value', envKey: 'DEMO_TOKEN', ttlMs: 50 };
    },
  });
  const policy = Policy.trusted({
    principal: { id: 'admin', kind: 'human' },
    capabilities: ['secrets.use:demo', 'process.shell'],
    broker,
    now: () => now,
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf %s "$DEMO_TOKEN"',
      secrets: ['demo'],
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.stdout, 'ttl-secret-value');
    assert.equal(redactSecrets('token=ttl-secret-value', ['ttl-secret-value']), 'token=[REDACTED]');
  }, policy);

  now = 1_000_100;
  await withJob(async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf %s "$DEMO_TOKEN"',
          secrets: ['demo'],
        }),
      PolicyDeniedError,
    );
  }, policy);
});

test('secret key detection strips authorization/credential-style env names', () => {
  for (const key of [
    'HTTP_AUTHORIZATION',
    'SERVICE_CREDENTIALS',
    'MY_CREDENTIAL',
    'APP_API_KEY',
    'X_TOKEN',
    'DB_PASSWORD',
    'SIGNING_SECRET',
    'TLS_PRIVATE_KEY',
    'GPG_PASSPHRASE',
    'COMMANDER_OAUTH_SERVICE_TOKEN_FILE',
    'COMMANDER_BEARER_TOKEN_FILE',
  ]) {
    assert.equal(looksLikeSecretKey(key), true, key);
  }
  for (const key of [
    'PATH',
    'HOME',
    'NODE_ENV',
    'SSH_AUTH_SOCK',
    'XDG_RUNTIME_DIR',
    'MONKEY',
    'AUTHORIZATION_SERVER',
    'COMMANDER_OAUTH_AUTHORIZATION_SERVER',
    'COMMANDER_OAUTH_TOKEN_URL',
    'COMMANDER_OAUTH_JWKS_URL',
    'COMMANDER_OAUTH_INTROSPECTION_URL',
  ]) {
    assert.equal(looksLikeSecretKey(key), false, key);
  }
  assert.deepEqual(
    stripUngrantedSecrets({
      HTTP_AUTHORIZATION: 'Bearer abc',
      SERVICE_CREDENTIALS: 'opaque',
      NODE_ENV: 'test',
    }),
    { NODE_ENV: 'test' },
  );
  // Explicitly granted keys still pass through.
  assert.deepEqual(
    stripUngrantedSecrets({ HTTP_AUTHORIZATION: 'Bearer abc' }, ['HTTP_AUTHORIZATION']),
    { HTTP_AUTHORIZATION: 'Bearer abc' },
  );
});

test('stripUngrantedSecrets keeps OAuth endpoints and drops credentials', () => {
  const env = {
    COMMANDER_OAUTH_RESOURCE: 'https://commander.example.test',
    COMMANDER_OAUTH_AUTHORIZATION_SERVER: 'https://auth.example.test/application/o/commander',
    COMMANDER_OAUTH_TOKEN_URL: 'https://auth.example.test/oauth/token',
    COMMANDER_OAUTH_PLANE: 'internal',
    GITHUB_TOKEN: 'ghp_should-not-reach-child',
    OPENAI_API_KEY: 'sk-should-not-reach-child',
  };
  assert.deepEqual(stripUngrantedSecrets(env), {
    COMMANDER_OAUTH_RESOURCE: 'https://commander.example.test',
    COMMANDER_OAUTH_AUTHORIZATION_SERVER: 'https://auth.example.test/application/o/commander',
    COMMANDER_OAUTH_TOKEN_URL: 'https://auth.example.test/oauth/token',
    COMMANDER_OAUTH_PLANE: 'internal',
  });
  assert.equal(
    stripUngrantedSecrets(env, ['GITHUB_TOKEN']).GITHUB_TOKEN,
    'ghp_should-not-reach-child',
  );
});

test('a scrubbed child keeps OAuth endpoints and never sees credentials', async () => {
  await withJob(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: [
        '-e',
        "process.stdout.write([process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER, process.env.COMMANDER_OAUTH_TOKEN_URL, process.env.GITHUB_TOKEN].map((v) => v || 'ABSENT').join('|'))",
      ],
      envOverlay: {
        COMMANDER_OAUTH_AUTHORIZATION_SERVER: 'https://auth.example.test/application/o/commander',
        COMMANDER_OAUTH_TOKEN_URL: 'https://auth.example.test/oauth/token',
        GITHUB_TOKEN: 'ghp_should-never-reach-child',
      },
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(
      result.stdout,
      'https://auth.example.test/application/o/commander|https://auth.example.test/oauth/token|ABSENT',
    );
  }, Policy.trusted());
});

test('sandboxed policy cannot inject secrets even with a broker', async () => {
  const broker = new SecretBroker({
    resolve: () => ({ value: 'nope', envKey: 'DEMO_TOKEN', ttlMs: 60_000 }),
  });
  const policy = Policy.sandboxed({
    principal: { id: 'mcp', kind: 'chatgpt' },
    broker,
  });
  await withJob(async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'true',
          secrets: ['demo'],
        }),
      PolicyDeniedError,
    );
  }, policy);
});
