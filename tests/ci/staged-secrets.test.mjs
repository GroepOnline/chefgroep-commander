import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkStagedSecrets,
  isForbiddenSecretPath,
  scanAddedLines,
  scanLine,
  unquoteGitPath,
} from '../../scripts/ci/check-staged-secrets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/check-staged-secrets.mjs');

function git(cwd, args, env = process.env) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env });
}

function initRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-staged-secrets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  return dir;
}

test('isForbiddenSecretPath blocks dotenv and private key files while allowing templates', () => {
  assert.ok(isForbiddenSecretPath('.env'));
  assert.ok(isForbiddenSecretPath('.env.local'));
  assert.ok(isForbiddenSecretPath('deploy/.env.production'));
  assert.ok(isForbiddenSecretPath('certs/server.pem'));
  assert.ok(isForbiddenSecretPath('secrets/signing.key'));
  assert.ok(isForbiddenSecretPath('ssh/id_ed25519'));
  assert.ok(isForbiddenSecretPath('ssh/id_rsa'));

  assert.equal(isForbiddenSecretPath('.env.example'), null);
  assert.equal(isForbiddenSecretPath('integrations/app/.env.sample'), null);
  assert.equal(isForbiddenSecretPath('.env.template'), null);
  assert.equal(isForbiddenSecretPath('ssh/id_ed25519.pub'), null);
  assert.equal(isForbiddenSecretPath('scripts/ci/check-staged-secrets.mjs'), null);
});

test('scanLine detects high-confidence secrets and respects placeholders and allow markers', () => {
  const ghToken = ['ghp', '_', 'A1b2C3d4E5f6'.repeat(3)].join('');
  const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const privKey = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
  const openaiKey = ['sk-proj-', 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'].join('');
  const envSecret = ['API_SECRET_KEY=', 'v9X2mQ7kL4pR8wZ1nB6tY3cH'].join('');
  const dbUrl = ['postgres://admin:', 'S3cr3tP4ssw0rd!@db.prod.internal:5432/app'].join('');

  assert.ok(scanLine(`const token = "${ghToken}";`).some((h) => h.rule === 'github-token'));
  assert.ok(scanLine(`aws_key=${awsKey}`).some((h) => h.rule === 'aws-access-key'));
  assert.ok(scanLine(privKey).some((h) => h.rule === 'private-key'));
  assert.ok(scanLine(`OPENAI_API_KEY=${openaiKey}`).some((h) => h.rule === 'openai-api-key'));
  assert.ok(scanLine(envSecret).some((h) => h.rule === 'env-secret-assignment'));
  assert.ok(scanLine(dbUrl).some((h) => h.rule === 'credentialed-url'));

  // Placeholders, local loopback URLs, and allow markers in test/fixture files are permitted.
  assert.deepEqual(scanLine('API_SECRET_KEY=example_placeholder_value_here'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=${MY_SECRET_FROM_ENV}'), []);
  assert.deepEqual(scanLine('postgres://dev:localpassword123@127.0.0.1:5432/dev'), []);
  assert.deepEqual(scanLine('postgres://user:pass@localhost:5432/db'), []);
  assert.deepEqual(scanLine('redis://default:localpassword123@[::1]:6379/0'), []);
  assert.deepEqual(
    scanLine(`const fixture = "${ghToken}"; // secret-scan: allow`, 'tests/ci/sample.test.mjs'),
    []
  );
  assert.deepEqual(
    scanLine(`const fixture = "${ghToken}"; # gitleaks:allow`, 'fixtures/tokens.env'),
    []
  );
});

test('scanLine restricts inline allow markers to test and fixture paths', () => {
  const ghToken = ['ghp', '_', 'B2c3D4e5F6g7'.repeat(3)].join('');

  // Non-test files and omitted paths must NOT bypass secret detection.
  assert.ok(
    scanLine(`const token = "${ghToken}"; // secret-scan: allow`).some(
      (h) => h.rule === 'github-token'
    )
  );
  assert.ok(
    scanLine(`const token = "${ghToken}"; // secret-scan: allow`, 'src/auth.mjs').some(
      (h) => h.rule === 'github-token'
    )
  );
  assert.ok(
    scanLine(`const token = "${ghToken}"; # gitleaks:allow`, 'packages/gateway/src/cli.mjs').some(
      (h) => h.rule === 'github-token'
    )
  );

  // Test, spec, fixture, and mock paths ARE allowed to use inline allow markers.
  for (const allowedPath of [
    'tests/unit/auth.mjs',
    'test/auth.js',
    'packages/gateway/__tests__/auth.mjs',
    'src/auth.test.mjs',
    'src/auth.spec.ts',
    'fixtures/sample.json',
    'packages/policy/mocks/tokens.mjs',
  ]) {
    assert.deepEqual(
      scanLine(`const fixture = "${ghToken}"; // secret-scan: allow`, allowedPath),
      [],
      allowedPath
    );
    assert.deepEqual(
      scanLine(`const fixture = "${ghToken}"; # gitleaks:allow`, allowedPath),
      [],
      allowedPath
    );
  }
});

test('scanLine flags real credentials starting with placeholder prefixes while allowing genuine placeholders', () => {
  const realYourPass = ['DB_PASSWORD=', 'your-real-pass-2024abc'].join('');
  const realExampleSecret = ['API_SECRET_KEY=', 'example-prod-9f8e7d6c5b'].join('');
  const realFakeToken = ['API_TOKEN=', 'fake_s3cr3t_value_2025'].join('');
  const realPrefixX = ['AUTH_SECRET=', 'xxxx1234realpassword'].join('');

  assert.ok(
    scanLine(realYourPass).some((h) => h.rule === 'env-secret-assignment'),
    'your-real-pass-2024abc must be flagged'
  );
  assert.ok(
    scanLine(realExampleSecret).some((h) => h.rule === 'env-secret-assignment'),
    'example-prod-9f8e7d6c5b must be flagged'
  );
  assert.ok(
    scanLine(realFakeToken).some((h) => h.rule === 'env-secret-assignment'),
    'fake_s3cr3t_value_2025 must be flagged'
  );
  assert.ok(
    scanLine(realPrefixX).some((h) => h.rule === 'env-secret-assignment'),
    'xxxx1234realpassword must be flagged'
  );

  assert.deepEqual(scanLine('API_SECRET_KEY=your-api-key-here'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=your_secret_here'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=<placeholder-secret>'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=xxxxxxxxxxxxxxxx'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=example_placeholder_value_here'), []);
});

test('scanLine detects credentialed URLs whose password contains slashes', () => {
  const slashPg = ['postgres://app:', 'pa/ss1234@db.prod.example.com/x'].join('');
  const slashHttps = ['https://user:', 'sec/ret99@api.prod.example.com/v1'].join('');

  assert.ok(
    scanLine(slashPg).some((h) => h.rule === 'credentialed-url'),
    'postgres URL with / in password must be flagged'
  );
  assert.ok(
    scanLine(slashHttps).some((h) => h.rule === 'credentialed-url'),
    'https URL with / in password must be flagged'
  );
});

test('scanLine flags spoofed loopback hostnames on credentialed URLs', () => {
  const spoofedLocalhost = ['https://user:', 'pass@localhost.evil.example/db'].join('');
  const spoofedLoopbackIp = ['https://user:', 'pass@127.0.0.1.evil.example/db'].join('');

  assert.ok(
    scanLine(spoofedLocalhost).some((h) => h.rule === 'credentialed-url'),
    'localhost.evil.example must be flagged'
  );
  assert.ok(
    scanLine(spoofedLoopbackIp).some((h) => h.rule === 'credentialed-url'),
    '127.0.0.1.evil.example must be flagged'
  );
  assert.deepEqual(scanLine('postgres://user:pass@localhost:5432/db'), []);
  assert.deepEqual(scanLine('postgres://user:pass@127.0.0.1:5432/db'), []);
  assert.deepEqual(scanLine('postgres://user:pass@[::1]:5432/db'), []);
});

test('scanAddedLines reports accurate file and line numbers only for added lines', () => {
  const token = ['ghp', '_', 'Z9y8X7w6V5u4'.repeat(3)].join('');
  const diff = [
    'diff --git a/src/app.mjs b/src/app.mjs',
    'index 1111111..2222222 100644',
    '--- a/src/app.mjs',
    '+++ b/src/app.mjs',
    '@@ -10,0 +11,2 @@',
    '+const ok = true;',
    `+const leaked = "${token}";`,
  ].join('\n');

  const findings = scanAddedLines(diff);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'src/app.mjs');
  assert.equal(findings[0].line, 12);
  assert.equal(findings[0].rule, 'github-token');
});

test('scanAddedLines scans added lines starting with "++ " without corrupting currentFile', () => {
  const token = ['ghp', '_', 'Q1w2E3r4T5y6'.repeat(3)].join('');
  const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const diff = [
    'diff --git a/src/notes.md b/src/notes.md',
    'index 1111111..2222222 100644',
    '--- a/src/notes.md',
    '+++ b/src/notes.md',
    '@@ -1,0 +2,3 @@',
    '+normal line',
    `+++ token="${token}"`,
    `+next="${awsKey}"`,
  ].join('\n');

  const findings = scanAddedLines(diff);
  assert.equal(findings.length, 2);
  assert.deepEqual(
    findings.map((f) => ({ file: f.file, line: f.line, rule: f.rule })),
    [
      { file: 'src/notes.md', line: 3, rule: 'github-token' },
      { file: 'src/notes.md', line: 4, rule: 'aws-access-key' },
    ]
  );
});

test('scanAddedLines enforces test/fixture path restriction for inline allow markers', () => {
  const token = ['ghp', '_', 'K9l8M7n6O5p4'.repeat(3)].join('');
  const diff = [
    'diff --git a/src/prod.mjs b/src/prod.mjs',
    '--- a/src/prod.mjs',
    '+++ b/src/prod.mjs',
    '@@ -1,0 +1,1 @@',
    `+const prod = "${token}"; // secret-scan: allow`,
    'diff --git a/tests/fixtures/sample.mjs b/tests/fixtures/sample.mjs',
    '--- a/tests/fixtures/sample.mjs',
    '+++ b/tests/fixtures/sample.mjs',
    '@@ -1,0 +1,1 @@',
    `+const fixture = "${token}"; // secret-scan: allow`,
  ].join('\n');

  const findings = scanAddedLines(diff);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'src/prod.mjs');
  assert.equal(findings[0].rule, 'github-token');
});

test('checkStagedSecrets blocks staged secrets on unborn HEAD and never prints raw secret values', (t) => {
  const dir = initRepo(t);
  const leaked = ['ghp', '_', 'M1n2O3p4Q5r6'.repeat(3)].join('');
  fs.writeFileSync(path.join(dir, 'config.mjs'), `export const token = '${leaked}';\n`);
  fs.writeFileSync(path.join(dir, '.env.local'), 'PORT=3000\n');
  git(dir, ['add', 'config.mjs', '.env.local']);

  const run = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /forbidden-env-file/);
  assert.match(run.stderr, /github-token/);
  assert.equal(run.stderr.includes(leaked), false, 'raw secret value must never be printed');
  assert.equal(run.stdout.includes(leaked), false, 'raw secret value must never be printed');
});

test('checkStagedSecrets respects GIT_INDEX_FILE for temporary commit indexes', (t) => {
  const dir = initRepo(t);
  fs.writeFileSync(path.join(dir, 'safe.txt'), 'hello\n');
  git(dir, ['add', 'safe.txt']);
  git(dir, ['commit', '-m', 'init']);

  // Create a clean default index, and a separate temporary index containing a secret.
  const tmpIndex = path.join(dir, '.git', 'index.temp-test');
  fs.copyFileSync(path.join(dir, '.git', 'index'), tmpIndex);

  const leaked = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  fs.writeFileSync(path.join(dir, 'secret.txt'), `key=${leaked}\n`);

  const tmpEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  git(dir, ['add', 'secret.txt'], tmpEnv);

  // Default index has nothing staged -> passes.
  assert.equal(checkStagedSecrets({ root: dir }).ok, true);
  // Temporary index has the staged secret -> blocked.
  const res = checkStagedSecrets({ root: dir, env: tmpEnv });
  assert.equal(res.ok, false);
  assert.ok(res.findings.some((f) => f.rule === 'aws-access-key' && f.file === 'secret.txt'));
});

test('scanAddedLines unquotes git-quoted non-ASCII and escaped diff paths', () => {
  const token = ['ghp', '_', 'U1v2W3x4Y5z6'.repeat(3)].join('');
  const diff = [
    'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"',
    'index 1111111..2222222 100644',
    '--- "a/caf\\303\\251.ts"',
    '+++ "b/caf\\303\\251.ts"',
    '@@ -1,0 +1,1 @@',
    `+export const token = "${token}";`,
  ].join('\n');

  const findings = scanAddedLines(diff);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'café.ts');
  assert.equal(findings[0].line, 1);
  assert.equal(findings[0].rule, 'github-token');
  assert.equal(unquoteGitPath('"b/dir/file\\"name\\\\x.ts"'), 'b/dir/file"name\\x.ts');
});

test('checkStagedSecrets reports unquoted non-ASCII filenames from git diff', (t) => {
  const dir = initRepo(t);
  const leaked = ['ghp', '_', 'N3o4P5q6R7s8'.repeat(3)].join('');
  fs.writeFileSync(path.join(dir, 'café.ts'), `export const token = '${leaked}';\n`);
  git(dir, ['add', 'café.ts']);

  const res = checkStagedSecrets({ root: dir });
  assert.equal(res.ok, false);
  assert.ok(res.findings.some((f) => f.rule === 'github-token' && f.file === 'café.ts'));
});

test('checkStagedSecrets supports --range scanning for pre-push branch parity', (t) => {
  const dir = initRepo(t);
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim();

  const leaked = ['npm_', 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'].join('');
  fs.writeFileSync(path.join(dir, 'publish.sh'), `echo "${leaked}"\n`);
  git(dir, ['add', 'publish.sh']);
  git(dir, ['commit', '-m', 'add token']);

  const res = checkStagedSecrets({ root: dir, range: `${baseSha}..HEAD` });
  assert.equal(res.ok, false);
  assert.ok(res.findings.some((f) => f.rule === 'npm-token' && f.file === 'publish.sh'));
});

test('scanAddedLines and scanLine detect env secret assignments on CRLF lines', () => {
  const crlfSecret = ['DB_PASSWORD=', 'v9X2mQ7kL4pR8wZ1nB6tY3cH'].join('');
  assert.ok(
    scanLine(`${crlfSecret}\r`).some((h) => h.rule === 'env-secret-assignment'),
    'scanLine must match CRLF env secret assignment'
  );

  const diff = [
    'diff --git a/config/runtime.env.template b/config/runtime.env.template',
    'index 1111111..2222222 100644',
    '--- a/config/runtime.env.template',
    '+++ b/config/runtime.env.template',
    '@@ -1,0 +1,2 @@',
    '+PORT=3000',
    `+${crlfSecret}`,
  ].join('\r\n');

  const findings = scanAddedLines(diff);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'config/runtime.env.template');
  assert.equal(findings[0].line, 2);
  assert.equal(findings[0].rule, 'env-secret-assignment');
});

test('scanLine detects env secrets with embedded # or quoted spaces without false positives', () => {
  const hashSecret = ['DB_PASSWORD=', 'Ab12#xyz9876543210'].join('');
  const hashSecretWithComment = ['DB_PASSWORD=', 'Ab12#xyz9876543210 # prod password'].join('');
  const quotedSpaces = ['API_SECRET="', 'my secret value with spaces 1234"'].join('');
  const singleQuoted = ["API_SECRET='", "my secret # with spaces 1234' # comment"].join('');

  assert.ok(
    scanLine(hashSecret).some((h) => h.rule === 'env-secret-assignment'),
    'unquoted env secret containing # must be flagged'
  );
  assert.ok(
    scanLine(hashSecretWithComment).some((h) => h.rule === 'env-secret-assignment'),
    'unquoted env secret containing # followed by inline comment must be flagged'
  );
  assert.ok(
    scanLine(quotedSpaces).some((h) => h.rule === 'env-secret-assignment'),
    'double-quoted env secret containing spaces must be flagged'
  );
  assert.ok(
    scanLine(singleQuoted).some((h) => h.rule === 'env-secret-assignment'),
    'single-quoted env secret containing # and spaces must be flagged'
  );

  // Empty values, placeholders, and short values with long inline comments must NOT false-positive.
  assert.deepEqual(scanLine('API_SECRET=""'), []);
  assert.deepEqual(scanLine('API_SECRET="                "'), []);
  assert.deepEqual(scanLine('API_SECRET="example_placeholder_value_here"'), []);
  assert.deepEqual(scanLine('API_SECRET= # TODO: set this in production environment'), []);
  assert.deepEqual(scanLine('DB_PASSWORD=short # this is a long inline comment'), []);
});

test('checkStagedSecrets range mode blocks secrets added in an earlier commit and removed later', (t) => {
  const dir = initRepo(t);
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim();

  // Commit 1 introduces a secret line and a forbidden .env file.
  const leaked = ['ghp', '_', 'R9s8T7u6V5w4'.repeat(3)].join('');
  fs.writeFileSync(path.join(dir, 'app.mjs'), `export const token = '${leaked}';\n`);
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n');
  git(dir, ['add', 'app.mjs', '.env']);
  git(dir, ['commit', '-m', 'accidentally add secret']);

  // Commit 2 removes both the secret line and the .env file.
  fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const ok = true;\n');
  fs.rmSync(path.join(dir, '.env'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'remove secret']);

  const res = checkStagedSecrets({ root: dir, range: `${baseSha}..HEAD` });
  assert.equal(res.ok, false);
  assert.ok(
    res.findings.some((f) => f.rule === 'github-token' && f.file === 'app.mjs'),
    'secret added in earlier commit must still be flagged in range mode'
  );
  assert.ok(
    res.findings.some((f) => f.rule === 'forbidden-env-file' && f.file === '.env'),
    'forbidden .env file added in earlier commit must still be flagged in range mode'
  );
});

test('checkStagedSecrets range mode catches secrets and forbidden files introduced in merge commits', (t) => {
  const dir = initRepo(t);
  fs.writeFileSync(path.join(dir, 'config.mjs'), 'export const mode = "base";\n');
  git(dir, ['add', 'config.mjs']);
  git(dir, ['commit', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim();

  git(dir, ['checkout', '-b', 'feature']);
  fs.writeFileSync(path.join(dir, 'config.mjs'), 'export const mode = "feature";\n');
  git(dir, ['add', 'config.mjs']);
  git(dir, ['commit', '-m', 'feature change']);

  git(dir, ['checkout', 'main']);
  fs.writeFileSync(path.join(dir, 'config.mjs'), 'export const mode = "main";\n');
  git(dir, ['add', 'config.mjs']);
  git(dir, ['commit', '-m', 'main change']);

  // Trigger a merge conflict and resolve it by introducing both a secret line and a forbidden .env file.
  const mergeAttempt = spawnSync('git', ['merge', '--no-commit', '--no-ff', 'feature'], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.notEqual(mergeAttempt.status, 0, 'expected merge conflict');

  const leaked = ['ghp', '_', 'M9n8B7v6C5x4'.repeat(3)].join('');
  fs.writeFileSync(
    path.join(dir, 'config.mjs'),
    `export const mode = "merged";\nexport const token = '${leaked}';\n`
  );
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n');
  git(dir, ['add', 'config.mjs', '.env']);
  git(dir, ['commit', '-m', 'resolve merge conflict']);

  const res = checkStagedSecrets({ root: dir, range: `${baseSha}..HEAD` });
  assert.equal(res.ok, false);
  assert.ok(
    res.findings.some((f) => f.rule === 'github-token' && f.file === 'config.mjs'),
    'secret added during merge conflict resolution must be flagged in range mode'
  );
  assert.ok(
    res.findings.some((f) => f.rule === 'forbidden-env-file' && f.file === '.env'),
    'forbidden .env file added in merge commit must be flagged in range mode'
  );
});
