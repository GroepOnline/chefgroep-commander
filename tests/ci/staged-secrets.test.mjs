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

  // Placeholders, local URLs, and explicit allow markers are permitted.
  assert.deepEqual(scanLine('API_SECRET_KEY=example_placeholder_value_here'), []);
  assert.deepEqual(scanLine('API_SECRET_KEY=${MY_SECRET_FROM_ENV}'), []);
  assert.deepEqual(scanLine('postgres://dev:localpassword123@127.0.0.1:5432/dev'), []);
  assert.deepEqual(scanLine(`const fixture = "${ghToken}"; // secret-scan: allow`), []);
  assert.deepEqual(scanLine(`const fixture = "${ghToken}"; # gitleaks:allow`), []);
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
