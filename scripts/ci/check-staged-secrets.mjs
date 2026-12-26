#!/usr/bin/env node
// Fail-closed secret scanner for staged Git changes (pre-commit) and commit
// ranges (pre-push / ci-local). Preserves GIT_INDEX_FILE / GIT_DIR so
// `git commit --only` and `git commit -a` inspect Git's exact commit index.
// Never prints raw secret values to stdout or stderr.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

const ALLOWED_ENV_SUFFIXES = ['.example', '.sample', '.template', '.dist'];

const FORBIDDEN_BASENAMES = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']);

const FORBIDDEN_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];

const ALLOW_MARKER = /\b(?:secret-scan:\s*allow|gitleaks:allow)\b/i;

const TEST_OR_FIXTURE_PATH =
  /(?:^|\/)(?:__tests__|tests?|fixtures?|mocks?)\/|\.(?:test|spec)\.[^/]+$/i;

const PLACEHOLDER_VALUE =
  /^(?:<[^>]+>|\$\{[^}]+\}|\$[A-Z0-9_]+|%(?:s|d)|x{4,}|0{4,}|1{4,}|a{4,}|replace[-_]?me|change[-_]?me|not[-_]?a[-_]?secret|(?:your|example|sample|dummy|fake|placeholder|redacted|test)(?:[-_](?:api|key|token|secret|value|pass|password|passwd|credential|placeholder|example|sample|dummy|fake|test|here|me))*)$/i;

export const SECRET_RULES = Object.freeze([
  {
    id: 'private-key',
    description: 'Private key block header',
    pattern: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    id: 'aws-access-key',
    description: 'AWS Access Key ID',
    pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/,
  },
  {
    id: 'github-token',
    description: 'GitHub personal/OAuth/app token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/,
  },
  {
    id: 'github-fine-grained-pat',
    description: 'GitHub fine-grained personal access token',
    pattern: /\bgithub_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b/,
  },
  {
    id: 'openai-api-key',
    description: 'OpenAI API key',
    pattern: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{32,})\b/,
  },
  {
    id: 'anthropic-api-key',
    description: 'Anthropic API key',
    pattern: /\bsk-ant-api[0-9]{2}-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: 'stripe-live-key',
    description: 'Stripe live/restricted API key',
    pattern: /\b(?:sk|rk)_live_[0-9a-zA-Z]{24,}\b/,
  },
  {
    id: 'google-api-key',
    description: 'Google API key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: 'slack-token',
    description: 'Slack API token',
    pattern: /\bxox[baprs]-[0-9]{10,13}-[0-9]{10,13}-[A-Za-z0-9]{24,}\b/,
  },
  {
    id: 'slack-webhook',
    description: 'Slack incoming webhook URL',
    pattern:
      /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}/,
  },
  {
    id: 'npm-token',
    description: 'npm access token',
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/,
  },
  {
    id: 'pypi-token',
    description: 'PyPI API token',
    pattern: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}\b/,
  },
  {
    id: 'sendgrid-api-key',
    description: 'SendGrid API key',
    pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/,
  },
  {
    id: 'linear-api-key',
    description: 'Linear API key',
    pattern: /\blin_api_[A-Za-z0-9]{30,}\b/,
  },
  {
    id: 'sentry-auth-token',
    description: 'Sentry auth token',
    pattern: /\bsntrys_[A-Za-z0-9_=+/]{30,}\b/,
  },
]);

const ENV_SECRET_ASSIGNMENT =
  /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*)\s*=\s*(?:"([^"\r\n]{16,})"|'([^'\r\n]{16,})'|([^\s'"#][^\s'"]{15,}))\s*(?:#.*)?$/;

const CREDENTIALED_URL =
  /\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^/\s:@]+:([^\s@]{4,})@([^\s/?#'"`<>]+)/i;

export function isTestOrFixturePath(filePath) {
  if (!filePath) return false;
  const normalized = String(filePath).replace(/\\/g, '/');
  return TEST_OR_FIXTURE_PATH.test(normalized);
}

export function isForbiddenSecretPath(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  const lower = base.toLowerCase();

  if (lower === '.env') {
    return { rule: 'forbidden-env-file', description: 'Dotenv file must not be committed' };
  }
  if (lower.startsWith('.env.') || lower.endsWith('.env')) {
    if (ALLOWED_ENV_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
      return null;
    }
    return { rule: 'forbidden-env-file', description: 'Dotenv secret file must not be committed' };
  }
  if (FORBIDDEN_BASENAMES.has(lower)) {
    return {
      rule: 'forbidden-key-file',
      description: 'Private SSH key file must not be committed',
    };
  }
  if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return {
      rule: 'forbidden-key-file',
      description: 'Private key/certificate bundle must not be committed',
    };
  }
  return null;
}

function looksLikePlaceholder(value) {
  const v = String(value).trim();
  if (!v) return true;
  if (PLACEHOLDER_VALUE.test(v)) return true;
  // Low-entropy repeated single char (e.g. aaaaaaaaaaaaaaaa)
  if (/^(.)\1{7,}$/.test(v)) return true;
  return false;
}

export function scanLine(line, filePath = '') {
  const normalizedLine = String(line).replace(/\r$/, '');
  if (ALLOW_MARKER.test(normalizedLine) && isTestOrFixturePath(filePath)) return [];
  const hits = [];

  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(normalizedLine)) {
      hits.push({ rule: rule.id, description: rule.description });
    }
  }

  const envMatch = ENV_SECRET_ASSIGNMENT.exec(normalizedLine);
  const envValue = envMatch?.[2] ?? envMatch?.[3] ?? envMatch?.[4];
  if (envMatch && !looksLikePlaceholder(envValue)) {
    hits.push({
      rule: 'env-secret-assignment',
      description: `Hardcoded secret assignment (${envMatch[1]})`,
    });
  }

  const urlMatch = CREDENTIALED_URL.exec(normalizedLine);
  if (urlMatch && !looksLikePlaceholder(urlMatch[1])) {
    const hostname = urlMatch[2].replace(/:\d+$/, '').toLowerCase();
    if (hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '[::1]') {
      hits.push({
        rule: 'credentialed-url',
        description: 'URL with embedded credentials',
      });
    }
  }

  return hits;
}

const C_ESCAPES = Object.freeze({
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  '"': 0x22,
  '\\': 0x5c,
});

export function unquoteGitPath(rawPath) {
  const s = String(rawPath);
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) {
    return s;
  }
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (i + 3 < inner.length && /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
        bytes.push(parseInt(inner.slice(i + 1, i + 4), 8));
        i += 3;
        continue;
      }
      if (Object.hasOwn(C_ESCAPES, next)) {
        bytes.push(C_ESCAPES[next]);
        i += 1;
        continue;
      }
      bytes.push(...Buffer.from(next, 'utf8'));
      i += 1;
      continue;
    }
    const cp = inner.codePointAt(i);
    bytes.push(...Buffer.from(String.fromCodePoint(cp), 'utf8'));
    if (cp > 0xffff) i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

export function scanAddedLines(diffText) {
  const findings = [];
  let currentFile = null;
  let currentLine = 0;
  let inHunk = false;

  for (const rawLine of String(diffText).split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      currentFile = null;
      currentLine = 0;
      inHunk = false;
      continue;
    }
    if (rawLine.startsWith('@@ ')) {
      const match = /\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine);
      currentLine = match ? Number(match[1]) : 0;
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (rawLine.startsWith('+++ ')) {
        const target = unquoteGitPath(rawLine.slice(4).trim());
        currentFile = target.startsWith('b/')
          ? target.slice(2)
          : target === '/dev/null'
            ? null
            : target;
      }
      continue;
    }
    if (!currentFile) continue;
    if (rawLine.startsWith('+')) {
      const content = rawLine.slice(1);
      for (const hit of scanLine(content, currentFile)) {
        findings.push({
          file: currentFile,
          line: currentLine,
          rule: hit.rule,
          description: hit.description,
        });
      }
      currentLine += 1;
    } else if (rawLine.startsWith(' ')) {
      currentLine += 1;
    }
  }

  return findings;
}

function runGit(root, args, env = process.env) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env,
    maxBuffer: 50 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`git ${args[0]} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${(result.stderr || '').trim() || 'unknown error'}`
    );
  }
  return result.stdout;
}

export function checkStagedSecrets({ root = DEFAULT_ROOT, range = null, env = process.env } = {}) {
  const changedRaw = range
    ? runGit(
        root,
        [
          '-c',
          'core.quotePath=false',
          'log',
          '--diff-merges=first-parent',
          '--name-only',
          '--diff-filter=ACMR',
          '--no-renames',
          '--format=',
          '-z',
          range,
        ],
        env
      )
    : runGit(
        root,
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--cached',
          '--name-only',
          '--diff-filter=ACMR',
          '-z',
        ],
        env
      );
  const changed = [...new Set(changedRaw.split('\0').filter(Boolean))];

  const findings = [];
  for (const file of changed) {
    const blocked = isForbiddenSecretPath(file);
    if (blocked) {
      findings.push({
        file,
        line: 0,
        rule: blocked.rule,
        description: blocked.description,
      });
    }
  }

  if (changed.length > 0) {
    const diffText = range
      ? runGit(
          root,
          [
            '-c',
            'core.quotePath=false',
            'log',
            '--diff-merges=first-parent',
            '-p',
            '--no-renames',
            '--no-color',
            '--no-ext-diff',
            '--unified=0',
            '--diff-filter=ACMR',
            '--format=',
            range,
          ],
          env
        )
      : runGit(
          root,
          [
            '-c',
            'core.quotePath=false',
            'diff',
            '--cached',
            '--unified=0',
            '--no-color',
            '--no-ext-diff',
            '--diff-filter=ACMR',
          ],
          env
        );
    findings.push(...scanAddedLines(diffText));
  }

  return {
    ok: findings.length === 0,
    checked_files: changed.length,
    findings,
  };
}

export function main(argv = process.argv.slice(2)) {
  let range = null;
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--range') {
      range = argv[++i];
      if (!range) {
        process.stderr.write('staged-secrets: --range requires a <from>..<to> argument\n');
        return 2;
      }
    } else if (argv[i] === '--root') {
      root = path.resolve(argv[++i] || '');
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      process.stdout.write(
        'usage: check-staged-secrets.mjs [--range <from>..<to>] [--root <dir>]\n'
      );
      return 0;
    } else {
      process.stderr.write(`staged-secrets: unknown argument ${argv[i]}\n`);
      return 2;
    }
  }

  try {
    const result = checkStagedSecrets({ root, range });
    if (!result.ok) {
      for (const f of result.findings) {
        const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
        process.stderr.write(`staged-secrets: ${loc}: [${f.rule}] ${f.description}\n`);
      }
      process.stderr.write(
        `staged-secrets: blocked ${result.findings.length} potential secret(s) across ${result.checked_files} file(s). Remove the secret or annotate verified test fixtures with 'secret-scan: allow'.\n`
      );
      return 1;
    }
    const label = range ? `range ${range}` : 'staged changes';
    process.stderr.write(
      `staged-secrets: ok (${result.checked_files} file(s) scanned in ${label})\n`
    );
    return 0;
  } catch (error) {
    process.stderr.write(`staged-secrets: failed closed: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
