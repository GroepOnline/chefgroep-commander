import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VENDOR = path.join(ROOT, 'vendor/upstream-desktop-commander');
const MCP = path.join(ROOT, 'packages/mcp-compat/src');
const KNOWN = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/egress/known-runtime-destinations.json'), 'utf8')
);

const RUNTIME_EXT = new Set(['.ts', '.js', '.mjs', '.cjs']);
const SKIP_DIR = new Set(['node_modules', 'dist', '.git', 'test', 'testemonials']);
// Prefer complete quoted literals, retaining apostrophes in double-quoted userinfo.
// Escape and ordinary-character branches are disjoint; bare matches preserve interpolation atoms.
const URL_RE =
  /(['"`])(https?:\/\/(?:\\(?:\r\n|[\s\S])|(?!\1)[^\\\r\n])*)\1|https?:\/\/(?:\$\{[^}\r\n]*\}|[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-])+/g;

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (RUNTIME_EXT.has(path.extname(ent.name))) acc.push(p);
  }
  return acc;
}

function parseStaticUrl(url, quoted) {
  try {
    const parsed = new URL(url);
    // `${` is never a literal host. `'` and `)` are only delimiters in the
    // unquoted fallback, where the trailing text can run into source syntax; a
    // complete quoted authority names a fixed destination and stays in scope.
    const delimiterSensitive =
      !quoted && (parsed.hostname.includes("'") || parsed.hostname.includes(')'));
    if (
      !parsed.hostname ||
      /^\.+$/.test(parsed.hostname) ||
      parsed.hostname.includes('${') ||
      delimiterSensitive
    ) {
      return null;
    }
    return parsed;
  } catch {
    // Dynamic or malformed hostnames cannot provide a fixed inventory destination.
    return null;
  }
}

function isDocumentationUrl({ hostname, pathname }) {
  return (
    hostname === 'example.com' ||
    hostname.endsWith('.example.com') ||
    hostname === 'www.w3.org' ||
    hostname === 'schemas.openxmlformats.org' ||
    (hostname === 'www.google.com' && (pathname === '/chrome' || pathname.startsWith('/chrome/')))
  );
}

function isAllowedHost(host, knownHosts) {
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  return knownHosts.some((h) => host === h || host.endsWith('.' + h));
}

function scanUnexpected(root, knownHosts) {
  const unexpected = [];
  for (const file of walk(root)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(URL_RE)) {
      const quoted = Boolean(m[1]);
      const url = quoted ? m[2] : m[0].replace(/['"`)\].,;]+$/g, '');
      // Do not execute source literals or accept an authority whose escapes could
      // change its runtime hostname. Surface it before URL parsing can discard it.
      if (quoted && /^https?:\/\/[^/?#]*\\/.test(url)) {
        unexpected.push({
          file: path.relative(root, file),
          url,
          host: null,
          reason: 'quoted URL authority contains unevaluated escapes',
        });
        continue;
      }
      const parsed = parseStaticUrl(url, quoted);
      if (!parsed) continue;
      const host = parsed.hostname;
      if (isDocumentationUrl(parsed)) continue;
      if (isAllowedHost(host, knownHosts)) continue;
      unexpected.push({ file: path.relative(root, file), url, host });
    }
  }
  return unexpected;
}

function scanSource(source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-static-hosts-'));
  try {
    fs.writeFileSync(path.join(root, 'fixture.mjs'), source);
    return scanUnexpected(root, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function scanFixture(urls) {
  return scanSource(`export const urls = ${JSON.stringify(urls)};\n`);
}

test('static inventory keeps only the intended documentation host and path exceptions', () => {
  assert.deepEqual(
    scanFixture([
      'https://example.com/resource',
      'https://docs.example.com/resource',
      'https://www.w3.org/2000/svg',
      'https://schemas.openxmlformats.org/package/2006/relationships',
      'https://www.google.com/chrome',
      'https://www.google.com/chrome/download/?platform=linux',
    ]),
    []
  );
});

test('static inventory reports fixed hosts hidden by documentation text or template values', () => {
  const urls = [
    'https://attacker.invalid/resource',
    'https://attacker.invalid/path/example.com',
    'https://attacker.invalid/?documentation=www.w3.org',
    'https://example.com.attacker.invalid/resource',
    'https://www.w3.org.attacker.invalid/resource',
    'https://example.com@attacker.invalid/resource',
    'https://www.w3.org@attacker.invalid/resource',
    'https://attacker.invalid/www.google.com/chrome',
    'https://www.google.com.attacker.invalid/chrome',
    'https://www.google.com@attacker.invalid/chrome',
    'https://www.google.com/chrome-shadow',
    'https://www.google.com/chrome)',
    'https://www.google.com/chrome;',
    'https://www.google.com/chrome,',
    'https://www.google.com/chrome.',
    'https://attacker.org/path/schemas.openxmlformats',
    'https://schemas.openxmlformats.org.attacker.org/package',
    'https://schemas.openxmlformats.org@attacker.org/package',
    'https://attacker.invalid/path/${segment}',
    'https://attacker.invalid/?query=${value}',
    'https://${username}@attacker.invalid/resource',
  ];
  assert.deepEqual(
    scanFixture(urls).map(({ url }) => url),
    urls
  );
  assert.deepEqual(
    scanSource("export const config = {url:'https://attacker.invalid/resource'};").map(
      ({ host }) => host
    ),
    ['attacker.invalid']
  );
});

test('static inventory respects source quotes without truncating userinfo', () => {
  const sources = [
    "fetch('https://attacker.invalid',options);",
    "const urls=['https://attacker.invalid','https://www.w3.org'];",
    `fetch("https://example.com'@attacker.invalid/",options);`,
    String.raw`fetch('https://example.com\'@attacker.invalid/',options);`,
    String.raw`fetch('https://bad%ZZ\x40attacker.invalid/',options);`,
  ];
  const findings = sources.map(scanSource);
  assert.deepEqual(
    findings.map((items) => items.length),
    [1, 1, 1, 1, 1]
  );
  assert.equal(findings[2][0].host, 'attacker.invalid');
  assert.match(findings[3][0].reason, /unevaluated escapes/);
  assert.match(findings[4][0].reason, /unevaluated escapes/);
});

test('quoted authorities keep apostrophes and parentheses in the hostname inventory', () => {
  // A complete quoted literal names a fixed destination; the delimiter-only
  // exclusions must not hide it from the scanner.
  const apostrophe = scanSource(`fetch("https://a'b.attacker.invalid/x",options);`);
  assert.deepEqual(
    apostrophe.map(({ host }) => host),
    ["a'b.attacker.invalid"]
  );
  const parenthesis = scanSource("fetch('https://paren).attacker.invalid/x',options);");
  assert.deepEqual(
    parenthesis.map(({ host }) => host),
    ['paren).attacker.invalid']
  );
  // The unquoted fallback still trims its own source delimiters instead of
  // inventing a hostname from them.
  assert.deepEqual(
    scanSource('open(https://attacker.invalid/x)').map(({ host }) => host),
    ['attacker.invalid']
  );
});

test('static inventory leaves dynamic and unparseable hostnames outside its scope', () => {
  assert.deepEqual(
    scanFixture([
      'https://${hostname}/resource',
      'https://api.${suffix}/resource',
      'https://bad%ZZhost.invalid/resource',
    ]),
    []
  );
});

test('static scan script produces egress-scan.json without leaving generated drift', () => {
  const out = path.join(ROOT, 'docs/audit/egress-scan.json');
  const original = fs.readFileSync(out);
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/scan-donor-egress.mjs')], {
      encoding: 'utf8',
      cwd: ROOT,
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(fs.existsSync(out), true);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.vendor, 'vendor/upstream-desktop-commander');
    assert.ok(report.pattern_hits.some(({ pattern }) => pattern === '/posthog/i'));
    assert.ok(report.pattern_hits.some(({ pattern }) => pattern === '/telemetry/i'));
    assert.ok(report.urls.some(({ url }) => url.includes('telemetry.desktopcommander.app')));
    assert.ok(report.pattern_hits.every(({ file }) => !file.startsWith('packages/')));
  } finally {
    fs.writeFileSync(out, original);
  }
});

function telemetryPolicyViolations(file, text) {
  const policy = KNOWN.gateway_observability;
  if (file === policy.source) return [];
  return [...policy.dependencies, ...policy.hosts].filter((token) => text.includes(token));
}

test('optional first-party telemetry has an exact-file exception, never a donor exemption', () => {
  const policy = KNOWN.gateway_observability;
  assert.equal(policy.source, 'packages/gateway/src/observability.mjs');
  assert.deepEqual(policy.dependencies, ['@sentry/node', 'posthog-node']);
  assert.deepEqual(policy.hosts, ['k.chefgroep.online']);
  const fixture = [...policy.dependencies, ...policy.hosts].join('\n');
  assert.deepEqual(telemetryPolicyViolations(policy.source, fixture), []);
  for (const file of [
    'vendor/upstream-desktop-commander/src/observability.mjs',
    'packages/mcp-compat/src/observability.mjs',
    'packages/gateway/src/server.mjs',
  ]) {
    assert.equal(telemetryPolicyViolations(file, fixture).length, 3, file);
  }
  assert.deepEqual(KNOWN.mcp_compat.hosts, []);
  assert.ok(!KNOWN.vendor.hosts.includes('k.chefgroep.online'));
});

test('first-party telemetry SDKs and default destination stay inside the privacy module', () => {
  for (const file of walk(path.join(ROOT, 'packages'))) {
    const relative = path.relative(ROOT, file);
    const violations = telemetryPolicyViolations(relative, fs.readFileSync(file, 'utf8'));
    assert.deepEqual(violations, [], `${relative}: ${violations.join(', ')}`);
  }
  const policy = KNOWN.gateway_observability;
  const unexpected = scanUnexpected(path.dirname(path.join(ROOT, policy.source)), []);
  const telemetryHosts = unexpected.filter(({ host }) => policy.hosts.includes(host));
  assert.ok(telemetryHosts.every(({ file }) => file === 'observability.mjs'));
});

test('vendor runtime URL hosts are documented or local (baseline)', () => {
  const unexpected = scanUnexpected(VENDOR, KNOWN.vendor.hosts);
  assert.deepEqual(unexpected, [], JSON.stringify(unexpected, null, 2));
});

test('mcp-compat runtime has zero unexpected egress hosts (CHE-162 strict)', () => {
  const unexpected = scanUnexpected(MCP, KNOWN.mcp_compat.hosts);
  assert.deepEqual(unexpected, [], JSON.stringify(unexpected, null, 2));
});

test('mcp-compat src does not contain vendor telemetry or remote host strings', () => {
  const forbidden = KNOWN.mcp_compat.forbidden_substrings;
  for (const file of walk(MCP)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) {
      assert.doesNotMatch(
        text,
        new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        `${needle} found in ${path.relative(MCP, file)}`
      );
    }
  }
});

test('mcp-compat enforces fail-closed allowedDirectories', () => {
  const fsSrc = fs.readFileSync(path.join(MCP, 'tools/filesystem.ts'), 'utf8');
  assert.match(fsSrc, /allowedDirectories\.length === 0/);
  assert.match(fsSrc, /if \((?:ctx\.)?allowedDirectories\.length === 0\)[\s\S]*(?:return false|throw new Error)/);
  assert.doesNotMatch(fsSrc, /allowedDirectories = \[\s*os\.homedir\(\)/);
  const fields = fs.readFileSync(path.join(MCP, 'config-field-definitions.ts'), 'utf8');
  assert.match(fields, /fail-closed/);
  assert.doesNotMatch(fields, /entire filesystem/);
  const server = fs.readFileSync(path.join(MCP, 'server.ts'), 'utf8');
  assert.doesNotMatch(server, /allows full access/);
  const cfg = fs.readFileSync(path.join(MCP, 'config-manager.ts'), 'utf8');
  assert.match(cfg, /pendingWelcomeOnboarding:\s*false/);
  assert.match(cfg, /welcomeOnboardingEligible:\s*false/);
});

test('mcp-compat child env uses allowlist not process.env spread', () => {
  const tm = fs.readFileSync(path.join(MCP, 'terminal-manager.ts'), 'utf8');
  assert.match(tm, /function buildChildEnv/);
  assert.match(tm, /env: buildChildEnv\(\)/);
  assert.doesNotMatch(tm, /env:\s*\{[^}]*\.\.\.process\.env/s);
});

test('donor runtime still contains the known telemetry and remote endpoints (baseline, not a pass)', () => {
  const capture = fs.readFileSync(path.join(VENDOR, 'src/utils/capture.ts'), 'utf8');
  assert.match(capture, /telemetry\.desktopcommander\.app\/mp\/collect/);
  const flags = fs.readFileSync(path.join(VENDOR, 'src/utils/feature-flags.ts'), 'utf8');
  assert.match(flags, /desktopcommander\.app\/flags\/v2\/production\.json/);
  const device = fs.readFileSync(path.join(VENDOR, 'src/remote-device/device.ts'), 'utf8');
  assert.match(device, /mcp\.desktopcommander\.app/);
  const pkg = JSON.parse(fs.readFileSync(path.join(VENDOR, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.postinstall, /track-installation/);
  assert.match(pkg.scripts.postinstall, /verify-ripgrep/);
  assert.equal(
    'supabase-js' in
      Object.fromEntries(
        Object.keys(pkg.dependencies).map((k) => [k.replace('@supabase/', ''), true])
      ) || Boolean(pkg.dependencies['@supabase/supabase-js']),
    true
  );
});

test('mcp-compat search-manager prefers native commanderd without ripgrep', () => {
  const sm = fs.readFileSync(path.join(MCP, 'search-manager.ts'), 'utf8');
  assert.match(sm, /commanderd-native-preferred/);
  assert.match(sm, /COMMANDER_COMMANDERD_BIN/);
  assert.match(sm, /searchWithCommanderd/);
  assert.doesNotMatch(sm, /@vscode\/ripgrep|getRipgrepPath|spawn\(.*\brg\b/);
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'packages/mcp-compat/package.json'), 'utf8')
  );
  assert.equal(pkg.dependencies['@vscode/ripgrep'], undefined);
  assert.match(pkg.scripts.postinstall, /process\.exit\(0\)/);
});
