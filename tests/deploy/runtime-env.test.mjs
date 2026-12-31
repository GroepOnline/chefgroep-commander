import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = process.cwd();
const helper = 'deploy/linux/ensure-runtime-env.mjs';
function run(file, jobsDir, home) {
  return spawnSync(process.execPath, [helper, file, jobsDir], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
  });
}
function envMap(file) {
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2))
  );
}
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-env-'));
  const configDir = path.join(home, '.config', 'chefgroep-commander');
  const jobs = path.join(home, '.local', 'state', 'chefgroep-commander', 'jobs');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(jobs, { recursive: true });
  return { home, jobs, file: path.join(configDir, 'env') };
}

test('runtime env generates one persistent device id and durable jobs dir', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, 'COMMANDER_HOST=127.0.0.1\n');
    let result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    const first = envMap(f.file);
    assert.match(first.COMMANDER_DEVICE_ID, /^dev_[a-f0-9]{32}$/);
    assert.equal(first.COMMANDER_JOBS_DIR, f.jobs);
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
    result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(envMap(f.file).COMMANDER_DEVICE_ID, first.COMMANDER_DEVICE_ID);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env recovers the unique persisted ledger device id', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, `COMMANDER_JOBS_DIR=${f.jobs}\n`);
    fs.writeFileSync(
      path.join(f.jobs, 'runtime.json'),
      JSON.stringify({ device_id: 'dev_from_ledger' })
    );
    const result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(envMap(f.file).COMMANDER_DEVICE_ID, 'dev_from_ledger');
    assert.match(result.stdout, /device_identity_source=ledger/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env refuses multiple persisted device identities', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, `COMMANDER_JOBS_DIR=${f.jobs}\n`);
    fs.writeFileSync(path.join(f.jobs, 'runtime.json'), JSON.stringify({ device_id: 'dev_one' }));
    fs.writeFileSync(
      path.join(f.jobs, 'native-run-runtime.json'),
      JSON.stringify({ device_id: 'dev_two' })
    );
    const result = run(f.file, f.jobs, f.home);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /multiple device ids/);
    assert.equal(envMap(f.file).COMMANDER_DEVICE_ID, undefined);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env keeps a hostname device id already configured on the host', () => {
  const f = fixture();
  try {
    const original = `COMMANDER_HOST=127.0.0.1\nCOMMANDER_DEVICE_ID=bc-scan-arm\nCOMMANDER_JOBS_DIR=${f.jobs}\n`;
    fs.writeFileSync(f.file, original);
    const result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(f.file, 'utf8'), original);
    assert.match(result.stdout, /device_identity_source=existing/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env still rejects a device id with a path separator', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, `COMMANDER_DEVICE_ID=bad/id\nCOMMANDER_JOBS_DIR=${f.jobs}\n`);
    const result = run(f.file, f.jobs, f.home);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /configured COMMANDER_DEVICE_ID is invalid/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env refuses configured identity that conflicts with durable state', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, `COMMANDER_JOBS_DIR=${f.jobs}\nCOMMANDER_DEVICE_ID=dev_configured\n`);
    fs.writeFileSync(path.join(f.jobs, 'runtime.json'), JSON.stringify({ device_id: 'dev_other' }));
    const result = run(f.file, f.jobs, f.home);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /conflicts with persisted ledger identity/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env validates and preserves operator-configured JWKS OAuth variables verbatim', () => {
  const f = fixture();
  try {
    const original = [
      'COMMANDER_HOST=127.0.0.1',
      'COMMANDER_DEVICE_ID=bc-scan-arm',
      `COMMANDER_JOBS_DIR=${f.jobs}`,
      'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
      'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
      'COMMANDER_OAUTH_PLANE=internal',
      'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
      'COMMANDER_OAUTH_JWKS_CACHE_MS=60000',
      '',
    ].join('\n');
    fs.writeFileSync(f.file, original);
    const result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(f.file, 'utf8'), original);
    assert.match(result.stdout, /oauth_jwks_configured=true/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env preserves configured JWKS OAuth variables when generating device id and jobs dir', () => {
  const f = fixture();
  try {
    const oauthLines = [
      'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
      'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
      'COMMANDER_OAUTH_PLANE=internal',
      'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
    ];
    fs.writeFileSync(f.file, `${oauthLines.join('\n')}\n`);
    const result = run(f.file, f.jobs, f.home);
    assert.equal(result.status, 0, result.stderr);
    const updated = envMap(f.file);
    assert.equal(updated.COMMANDER_OAUTH_RESOURCE, 'https://commander.chefgroep.online/mcp');
    assert.equal(updated.COMMANDER_OAUTH_AUTHORIZATION_SERVER, 'https://auth.chefgroep.online');
    assert.equal(updated.COMMANDER_OAUTH_PLANE, 'internal');
    assert.equal(
      updated.COMMANDER_OAUTH_JWKS_URL,
      'https://auth.chefgroep.online/.well-known/jwks.json'
    );
    assert.match(updated.COMMANDER_DEVICE_ID, /^dev_[a-f0-9]{32}$/);
    assert.equal(updated.COMMANDER_JOBS_DIR, f.jobs);
    assert.match(result.stdout, /oauth_jwks_configured=true/);
  } finally {
    fs.rmSync(f.home, { recursive: true, force: true });
  }
});

test('runtime env rejects mixed JWKS + introspection and invalid JWKS OAuth configurations', () => {
  const cases = [
    [
      [
        'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=internal',
        'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
        'COMMANDER_OAUTH_INTROSPECTION_URL=https://auth.chefgroep.online/oauth/introspect',
      ],
      /cannot combine introspection and JWKS/,
    ],
    [
      ['COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json'],
      /OAuth JWKS requires an explicit URL, resource, authorization server and plane/,
    ],
    [
      [
        'COMMANDER_OAUTH_RESOURCE=http://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=internal',
        'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
      ],
      /COMMANDER_OAUTH_RESOURCE must be an HTTPS URL/,
    ],
    [
      [
        'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=bad plane!',
        'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
      ],
      /configured COMMANDER_OAUTH_PLANE is invalid/,
    ],
    [
      [
        'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=internal',
        'COMMANDER_OAUTH_JWKS_URL=https://auth.chefgroep.online/.well-known/jwks.json',
        'COMMANDER_OAUTH_JWKS_CACHE_MS=not-a-number',
      ],
      /COMMANDER_OAUTH_JWKS_CACHE_MS must be an integer/,
    ],
  ];
  for (const [lines, pattern] of cases) {
    const f = fixture();
    try {
      fs.writeFileSync(f.file, `COMMANDER_JOBS_DIR=${f.jobs}\n${lines.join('\n')}\n`);
      const result = run(f.file, f.jobs, f.home);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
    } finally {
      fs.rmSync(f.home, { recursive: true, force: true });
    }
  }
});

test('runtime env validates resource, plane, and JWKS cache settings in introspection mode', () => {
  const valid = fixture();
  try {
    const original = [
      'COMMANDER_HOST=127.0.0.1',
      'COMMANDER_DEVICE_ID=bc-scan-arm',
      `COMMANDER_JOBS_DIR=${valid.jobs}`,
      'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
      'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
      'COMMANDER_OAUTH_PLANE=internal',
      'COMMANDER_OAUTH_INTROSPECTION_URL=https://auth.chefgroep.online/oauth/introspect',
      'COMMANDER_OAUTH_SERVICE_TOKEN_FILE=/run/secrets/oauth-service-token',
      '',
    ].join('\n');
    fs.writeFileSync(valid.file, original);
    const result = run(valid.file, valid.jobs, valid.home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(valid.file, 'utf8'), original);
    assert.match(result.stdout, /oauth_jwks_configured=false/);
  } finally {
    fs.rmSync(valid.home, { recursive: true, force: true });
  }

  const invalidCases = [
    [
      [
        'COMMANDER_OAUTH_RESOURCE=http://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=internal',
        'COMMANDER_OAUTH_INTROSPECTION_URL=https://auth.chefgroep.online/oauth/introspect',
      ],
      /COMMANDER_OAUTH_RESOURCE must be an HTTPS URL/,
    ],
    [
      [
        'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=bad plane!',
        'COMMANDER_OAUTH_INTROSPECTION_URL=https://auth.chefgroep.online/oauth/introspect',
      ],
      /configured COMMANDER_OAUTH_PLANE is invalid/,
    ],
    [
      [
        'COMMANDER_OAUTH_RESOURCE=https://commander.chefgroep.online/mcp',
        'COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://auth.chefgroep.online',
        'COMMANDER_OAUTH_PLANE=internal',
        'COMMANDER_OAUTH_INTROSPECTION_URL=https://auth.chefgroep.online/oauth/introspect',
        'COMMANDER_OAUTH_JWKS_CACHE_MS=not-a-number',
      ],
      /COMMANDER_OAUTH_JWKS_CACHE_MS must be an integer/,
    ],
    [
      ['COMMANDER_OAUTH_JWKS_CACHE_MS=9999999'],
      /COMMANDER_OAUTH_JWKS_CACHE_MS must be an integer/,
    ],
  ];
  for (const [lines, pattern] of invalidCases) {
    const f = fixture();
    try {
      fs.writeFileSync(f.file, `COMMANDER_JOBS_DIR=${f.jobs}\n${lines.join('\n')}\n`);
      const result = run(f.file, f.jobs, f.home);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
    } finally {
      fs.rmSync(f.home, { recursive: true, force: true });
    }
  }
});

test('both Linux installers enforce runtime identity persistence', () => {
  const source = fs.readFileSync('deploy/linux/install-user-service.sh', 'utf8');
  const artifact = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /ensure-runtime-env\.mjs/);
  assert.match(artifact, /ensure-runtime-env\.mjs/);
});

function runCommand(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('ensure-runtime-env.mjs owns durable device identity and jobs-dir defaults', () => {
  const script = 'deploy/linux/ensure-runtime-env.mjs';
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /COMMANDER_DEVICE_ID/);
  assert.match(source, /COMMANDER_JOBS_DIR/);
  assert.match(source, /\.local\/state\/chefgroep-commander\/jobs/);
  assert.match(source, /persisted ledger identity/);
});

test('rewrite-commander-env.mjs atomically rewrites only the native runtime path', () => {
  const script = 'deploy/linux/rewrite-commander-env.mjs';
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /startsWith\('COMMANDER_COMMANDERD_BIN='\)/);
  assert.match(source, /fs\.renameSync\(tmp, file\)/);
  assert.match(source, /fs\.fsyncSync/);
  assert.doesNotMatch(source, /process\.env/);
});

test('artifact installer binds commanderd through the current release symlink', () => {
  const script = 'deploy/linux/install-artifact.sh';
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /current\/bin\/commanderd/);
});

test('node version probes neutralize FORCE_COLOR so output stays numeric', () => {
  // `node -p` colorizes numbers when FORCE_COLOR=1; raw \x1b[33m22\x1b[39m
  // output contains the ANSI digits (33/39) that break numeric gates.
  const scripts = [
    'deploy/linux/install-artifact.sh',
    'deploy/linux/install-remote.sh',
    'deploy/linux/doctor.sh',
    'deploy/ci-runners/bootstrap-runner-toolchain.sh',
    'deploy/ci-runners/bootstrap-platform-publisher.sh',
  ];
  for (const script of scripts) {
    const source = fs.readFileSync(script, 'utf8');
    assert.match(
      source,
      /env -u FORCE_COLOR node -p/,
      `${script} must unset FORCE_COLOR for its node -p version probe`
    );
  }
});

test('runtime env scripts parse with node', () => {
  const scripts = [
    'deploy/linux/ensure-runtime-env.mjs',
    'deploy/linux/rewrite-commander-env.mjs',
  ].filter(fs.existsSync);
  if (scripts.length === 0) {
    console.log('SKIP: runtime env scripts do not exist yet');
    return;
  }
  for (const script of scripts) {
    const result = runCommand(process.execPath, ['--check', script]);
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});
