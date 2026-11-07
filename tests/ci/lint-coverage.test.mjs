import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCanonicalLintScript,
  discoverAllSources,
  extractModuleSurface,
  runSourceAndTypeCheck,
  verifyAdrUniqueness,
  verifyModuleContracts,
  verifyPackageManifests,
} from '../../scripts/ci/check-sources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TARGET_PATTERNS = [
  /^packages\/[^/]+\/(?:src|bin)\/.*\.(?:js|mjs|cjs)$/,
  /^deploy\/.*\.mjs$/,
  /^scripts\/.*\.mjs$/,
  /^integrations\/[^/]+\/lib\/.*\.mjs$/,
  /^\.cursor\/skills\/.*\/helpers\/.*\.mjs$/,
];

function lintTargets() {
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .filter((file) => TARGET_PATTERNS.some((pattern) => pattern.test(file)))
    .sort();
}

function lintCheckedFiles() {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const paths = [...scripts.lint.matchAll(/node --check ('[^']+'|[^\s&]+)/g)].map(([, token]) =>
    token.startsWith("'") ? token.slice(1, -1) : token
  );
  return new Set(paths);
}

test('optional integration JavaScript survives canonical lint regeneration', () => {
  const proxy = 'integrations/chatgpt-sites-commander/lib/upstream-proxy.mjs';
  assert.ok(discoverAllSources(root).includes(proxy));
  assert.ok(buildCanonicalLintScript(root).includes(`node --check '${proxy}'`));
});

test('lint enumerates every tracked first-party JavaScript source', () => {
  const checked = lintCheckedFiles();
  const missing = lintTargets().filter((file) => !checked.has(file));
  assert.deepEqual(missing, [], `npm run lint does not syntax-check: ${missing.join(', ')}`);
  assert.ok(checked.has('packages/mcp-compat/bin/commander-stdio.mjs'));
  assert.equal(
    JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.lint,
    buildCanonicalLintScript(root)
  );
});

test('lint does not list files that are no longer tracked', () => {
  const targets = new Set(lintTargets());
  const stale = [...lintCheckedFiles()].filter((file) => !targets.has(file)).sort();
  assert.deepEqual(stale, [], `npm run lint lists untracked paths: ${stale.join(', ')}`);
});

test('lint excludes source-only TypeScript that node cannot execute', () => {
  const checked = lintCheckedFiles();
  const typescript = Object.keys(Object.fromEntries([...checked].map((f) => [f, 1]))).filter(
    (file) => file.endsWith('.ts')
  );
  assert.deepEqual(typescript, [], 'lint must not node --check TypeScript sources');
});

test('typecheck script performs real source discovery, module contract, manifest and ADR checks', async () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(scripts.typecheck, 'node scripts/ci/check-sources.mjs');
  assert.doesNotMatch(scripts.typecheck, /console\.log/);

  const discovered = discoverAllSources(root);
  assert.ok(
    discovered.length >= 300,
    'automatic source discovery must cover all first-party sources and tests'
  );
  assert.ok(discovered.includes('packages/mcp-compat/bin/commander-stdio.mjs'));
  const report = await runSourceAndTypeCheck({ root });
  assert.equal(report.ok, true, report.errors.join('\n'));
});

test('contract and ADR checks fail closed on broken imports, missing exports, bad manifests and duplicate ADRs', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-check-sources-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, 'packages/demo/src'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'docs/adr'), { recursive: true });

  fs.writeFileSync(
    path.join(tmp, 'packages/demo/package.json'),
    JSON.stringify({
      name: '@chefgroep/demo',
      version: '0.3.3',
      exports: { '.': './src/missing.js' },
    })
  );
  fs.writeFileSync(path.join(tmp, 'packages/demo/src/a.js'), 'export const existingSymbol = 1;\n');
  fs.writeFileSync(
    path.join(tmp, 'packages/demo/src/b.js'),
    "import { nonExistentSymbol } from './a.js';\nimport './does-not-exist.js';\nexport { nonExistentSymbol };\n"
  );

  fs.writeFileSync(path.join(tmp, 'docs/adr/ADR-0021-first.md'), '# ADR-0021: First decision\n');
  fs.writeFileSync(
    path.join(tmp, 'docs/adr/ADR-0021-duplicate.md'),
    '# ADR-0021: Duplicate decision\n'
  );
  fs.writeFileSync(
    path.join(tmp, 'docs/adr/ADR-0022-mismatch.md'),
    '# ADR-0099: Heading number mismatch\n'
  );

  const surface = extractModuleSurface(
    fs.readFileSync(path.join(tmp, 'packages/demo/src/a.js'), 'utf8')
  );
  assert.equal(surface.exports.has('existingSymbol'), true);

  const manifestErrors = verifyPackageManifests(tmp);
  assert.ok(
    manifestErrors.some((e) => e.includes('declared entrypoint "./src/missing.js" does not exist'))
  );

  const contractErrors = verifyModuleContracts(tmp, [
    'packages/demo/src/a.js',
    'packages/demo/src/b.js',
  ]);
  assert.ok(
    contractErrors.some((e) => e.includes('imports undeclared symbol "nonExistentSymbol"'))
  );
  assert.ok(
    contractErrors.some((e) => e.includes('relative import "./does-not-exist.js" does not exist'))
  );

  const adrErrors = verifyAdrUniqueness(tmp);
  assert.ok(adrErrors.some((e) => e.includes('duplicate ADR-0021')));
  assert.ok(
    adrErrors.some((e) => e.includes('title heading ADR-0099 does not match filename ADR-0022'))
  );
});
