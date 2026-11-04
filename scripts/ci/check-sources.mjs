#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

export const LINT_TARGET_PATTERNS = Object.freeze([
  /^packages\/[^/]+\/(?:src|bin)\/.*\.(?:js|mjs|cjs)$/,
  /^deploy\/.*\.(?:js|mjs|cjs)$/,
  /^scripts\/.*\.(?:js|mjs|cjs)$/,
  /^integrations\/[^/]+\/lib\/.*\.mjs$/,
  /^\.cursor\/skills\/.*\/helpers\/.*\.(?:js|mjs|cjs)$/,
]);

export const ALL_SOURCE_PATTERNS = Object.freeze([
  ...LINT_TARGET_PATTERNS,
  /^tests\/.*\.(?:js|mjs|cjs)$/,
]);

// Historical ADR-0009 pair predates ADR uniqueness enforcement; no other duplicate is permitted.
const GRANDFATHERED_ADR_DUPLICATES = new Map([
  [
    '0009',
    new Set(['ADR-0009-control-contract-v2.md', 'ADR-0009-sandbox-provider-target-fabric.md']),
  ],
]);

export function discoverTrackedFiles(root = DEFAULT_ROOT, patterns = ALL_SOURCE_PATTERNS) {
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return tracked.filter((file) => patterns.some((pattern) => pattern.test(file))).sort();
}

export function discoverUntrackedSources(root = DEFAULT_ROOT, patterns = ALL_SOURCE_PATTERNS) {
  const out = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return out.filter((file) => patterns.some((pattern) => pattern.test(file))).sort();
}

export function discoverAllSources(root = DEFAULT_ROOT, patterns = ALL_SOURCE_PATTERNS) {
  return [
    ...new Set([
      ...discoverTrackedFiles(root, patterns),
      ...discoverUntrackedSources(root, patterns),
    ]),
  ].sort();
}

export function buildCanonicalLintScript(root = DEFAULT_ROOT) {
  const files = discoverTrackedFiles(root, [
    /^packages\/[^/]+\/(?:src|bin)\/.*\.(?:js|mjs|cjs)$/,
    /^deploy\/.*\.mjs$/,
    /^scripts\/.*\.mjs$/,
    /^integrations\/[^/]+\/lib\/.*\.mjs$/,
    /^\.cursor\/skills\/.*\/helpers\/.*\.mjs$/,
  ]);
  const shellQuote = (str) => "'" + str.replace(/'/g, "'\\''") + "'";
  return files.map((file) => `node --check ${shellQuote(file)}`).join(' && ');
}

function maskTemplateLiteralsAndComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === '`' && source[i - 1] !== '\\') {
      out += '`';
      i += 1;
      while (i < n && source[i] !== '`') {
        if (source[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) {
        out += '`';
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < n && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\') {
          out += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += source[i];
        i += 1;
      }
      if (i < n) {
        out += source[i];
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function parseNamedSpecifiers(clause) {
  const names = [];
  for (const raw of clause.split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+as\s+/);
    const imported = parts[0].trim();
    const local = (parts[1] || parts[0]).trim();
    if (imported && local) {
      names.push({ imported, local });
    }
  }
  return names;
}

export function extractModuleSurface(source) {
  const clean = maskTemplateLiteralsAndComments(source);
  const exports = new Set();
  const reexportAll = [];
  const reexportNamed = [];
  const imports = [];

  for (const match of clean.matchAll(
    /^[ \t]*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm
  )) {
    exports.add(match[1]);
  }
  if (/^[ \t]*export\s+default\b/m.test(clean)) {
    exports.add('default');
  }
  for (const match of clean.matchAll(
    /^[ \t]*export\s*\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/gm
  )) {
    const specs = parseNamedSpecifiers(match[1]);
    const fromSpec = match[2] || null;
    if (fromSpec) {
      reexportNamed.push({ specifier: fromSpec, bindings: specs });
      for (const spec of specs) exports.add(spec.local);
    } else {
      for (const spec of specs) exports.add(spec.local);
    }
  }
  for (const match of clean.matchAll(
    /^[ \t]*export\s*\*\s*(?:as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+)?from\s*['"]([^'"]+)['"]/gm
  )) {
    if (match[1]) {
      exports.add(match[1]);
    } else {
      reexportAll.push(match[2]);
    }
  }

  for (const match of clean.matchAll(/^[ \t]*import\s+([\s\S]*?)\s+from\s*['"]([^'"]+)['"]/gm)) {
    const clause = match[1].trim();
    const specifier = match[2].trim();
    if (clause.includes('\nimport ') || clause.includes(';')) continue;
    const namedMatch = clause.match(/\{([^}]*)\}/);
    const named = namedMatch ? parseNamedSpecifiers(namedMatch[1]) : [];
    const withoutBraces = clause
      .replace(/\{[^}]*\}/, '')
      .replace(/,/g, ' ')
      .trim();
    const hasDefault = Boolean(withoutBraces && !withoutBraces.startsWith('*'));
    imports.push({ specifier, named, hasDefault });
  }
  for (const match of clean.matchAll(/^[ \t]*import\s*['"]([^'"]+)['"]/gm)) {
    imports.push({ specifier: match[1].trim(), named: [], hasDefault: false });
  }

  return { exports, reexportAll, reexportNamed, imports };
}

export function verifyPackageManifests(root = DEFAULT_ROOT) {
  const errors = [];
  const packagesDir = path.join(root, 'packages');
  if (!fs.existsSync(packagesDir)) return errors;

  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(packagesDir, entry.name);
    const pkgPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (err) {
      errors.push(`packages/${entry.name}/package.json: invalid JSON (${err.message})`);
      continue;
    }
    if (typeof pkg.name !== 'string' || !pkg.name.trim()) {
      errors.push(`packages/${entry.name}/package.json: missing package name`);
    }
    const targetPaths = [];
    if (typeof pkg.main === 'string') targetPaths.push(pkg.main);
    if (typeof pkg.exports === 'string') {
      targetPaths.push(pkg.exports);
    } else if (pkg.exports && typeof pkg.exports === 'object') {
      for (const value of Object.values(pkg.exports)) {
        if (typeof value === 'string') targetPaths.push(value);
      }
    }
    if (pkg.bin && typeof pkg.bin === 'object') {
      for (const value of Object.values(pkg.bin)) {
        if (typeof value === 'string') targetPaths.push(value);
      }
    }
    for (const rel of targetPaths) {
      if (entry.name === 'mcp-compat' && rel.startsWith('build/')) continue;
      const resolved = path.resolve(pkgDir, rel);
      if (!fs.existsSync(resolved)) {
        errors.push(
          `packages/${entry.name}/package.json: declared entrypoint "${rel}" does not exist`
        );
      }
    }
  }
  return errors;
}

export function verifyAdrUniqueness(root = DEFAULT_ROOT) {
  const errors = [];
  const adrDir = path.join(root, 'docs/adr');
  if (!fs.existsSync(adrDir)) return errors;

  const byNumber = new Map();
  for (const file of fs
    .readdirSync(adrDir)
    .filter((name) => name.endsWith('.md'))
    .sort()) {
    const match = file.match(/^ADR-([0-9]{4})-[a-z0-9-]+\.md$/);
    if (!match) {
      errors.push(`docs/adr/${file}: filename must match ADR-XXXX-<slug>.md`);
      continue;
    }
    const num = match[1];
    const list = byNumber.get(num) || [];
    list.push(file);
    byNumber.set(num, list);

    const content = fs.readFileSync(path.join(adrDir, file), 'utf8');
    const headingMatch = content.match(/^#\s+ADR-([0-9]{4})\b/m);
    if (!headingMatch) {
      errors.push(`docs/adr/${file}: missing "# ADR-${num}" title heading`);
    } else if (headingMatch[1] !== num) {
      errors.push(
        `docs/adr/${file}: title heading ADR-${headingMatch[1]} does not match filename ADR-${num}`
      );
    }
  }

  for (const [num, files] of byNumber.entries()) {
    if (files.length <= 1) continue;
    const allowed = GRANDFATHERED_ADR_DUPLICATES.get(num);
    if (allowed && files.length === allowed.size && files.every((file) => allowed.has(file))) {
      continue;
    }
    errors.push(`docs/adr: duplicate ADR-${num} files: ${files.join(', ')}`);
  }
  return errors;
}

export function verifyModuleContracts(root = DEFAULT_ROOT, files = discoverAllSources(root)) {
  const errors = [];
  const surfaces = new Map();

  for (const rel of files) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    if (rel.endsWith('.cjs')) continue;
    const source = fs.readFileSync(abs, 'utf8');
    surfaces.set(abs, { rel, ...extractModuleSurface(source) });
  }

  function resolveExports(abs, visited = new Set()) {
    if (visited.has(abs)) return new Set();
    visited.add(abs);
    const surface = surfaces.get(abs);
    if (!surface) return null;
    const all = new Set(surface.exports);
    for (const spec of surface.reexportAll) {
      if (!spec.startsWith('.')) continue;
      const targetAbs = path.resolve(path.dirname(abs), spec);
      const nested = resolveExports(targetAbs, visited);
      if (nested) {
        for (const item of nested) {
          if (item !== 'default') all.add(item);
        }
      }
    }
    return all;
  }

  for (const [abs, surface] of surfaces.entries()) {
    const dir = path.dirname(abs);
    for (const reexport of surface.reexportNamed) {
      if (!reexport.specifier.startsWith('.')) continue;
      const targetAbs = path.resolve(dir, reexport.specifier);
      if (!fs.existsSync(targetAbs)) {
        errors.push(`${surface.rel}: re-export target "${reexport.specifier}" does not exist`);
        continue;
      }
      const targetExports = resolveExports(targetAbs);
      if (!targetExports) continue;
      for (const binding of reexport.bindings) {
        if (!targetExports.has(binding.imported)) {
          errors.push(
            `${surface.rel}: re-exports missing symbol "${binding.imported}" from "${reexport.specifier}"`
          );
        }
      }
    }

    for (const spec of surface.reexportAll) {
      if (!spec.startsWith('.')) continue;
      const targetAbs = path.resolve(dir, spec);
      if (!fs.existsSync(targetAbs)) {
        errors.push(`${surface.rel}: export * target "${spec}" does not exist`);
      }
    }

    for (const imp of surface.imports) {
      if (!imp.specifier.startsWith('.')) continue;
      const targetAbs = path.resolve(dir, imp.specifier);
      if (!fs.existsSync(targetAbs)) {
        errors.push(`${surface.rel}: relative import "${imp.specifier}" does not exist`);
        continue;
      }
      if (targetAbs.endsWith('.cjs') || targetAbs.endsWith('.json')) continue;
      const targetExports = resolveExports(targetAbs);
      if (!targetExports) continue;
      if (imp.hasDefault && !targetExports.has('default')) {
        errors.push(
          `${surface.rel}: imports default from "${imp.specifier}" which has no default export`
        );
      }
      for (const binding of imp.named) {
        if (!targetExports.has(binding.imported)) {
          errors.push(
            `${surface.rel}: imports undeclared symbol "${binding.imported}" from "${imp.specifier}"`
          );
        }
      }
    }
  }

  const schemaPath = path.join(root, 'packages/protocol/schema/v1.json');
  if (fs.existsSync(schemaPath)) {
    try {
      const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
      if (
        !schema ||
        typeof schema !== 'object' ||
        schema.protocol !== 'chefgroep.commander.protocol.v1' ||
        schema.schema_version !== 1 ||
        !schema.$defs ||
        typeof schema.$defs !== 'object'
      ) {
        errors.push('packages/protocol/schema/v1.json: invalid protocol schema structure');
      }
    } catch (err) {
      errors.push(`packages/protocol/schema/v1.json: invalid JSON (${err.message})`);
    }
  }

  return errors;
}

export async function verifySyntaxAll(root = DEFAULT_ROOT, files = discoverAllSources(root)) {
  const errors = [];
  const concurrency = Math.max(2, Math.min(8, os.availableParallelism?.() ?? 4));
  let index = 0;

  async function worker() {
    while (index < files.length) {
      const current = files[index];
      index += 1;
      const abs = path.join(root, current);
      if (!fs.existsSync(abs)) continue;
      try {
        await execFileAsync(process.execPath, ['--check', abs], { cwd: root });
      } catch (err) {
        errors.push(
          `${current}: syntax check failed (${(err.stderr || err.message || '').trim()})`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return errors;
}

export async function runSourceAndTypeCheck({ root = DEFAULT_ROOT, syncLint = false } = {}) {
  if (syncLint) {
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.scripts.lint = buildCanonicalLintScript(root);
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  }

  const files = discoverAllSources(root);
  const syntaxErrors = await verifySyntaxAll(root, files);
  const manifestErrors = verifyPackageManifests(root);
  const contractErrors = verifyModuleContracts(root, files);
  const adrErrors = verifyAdrUniqueness(root);

  const errors = [...syntaxErrors, ...manifestErrors, ...contractErrors, ...adrErrors];
  return {
    ok: errors.length === 0,
    checked_files: files.length,
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const syncLint = process.argv.includes('--sync-lint');
  const result = await runSourceAndTypeCheck({ root: DEFAULT_ROOT, syncLint });
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(err);
    }
    process.exit(1);
  }
  console.log(
    JSON.stringify({
      ok: true,
      checked_files: result.checked_files,
      contracts: 'esm-exports+manifests+adr-uniqueness',
    })
  );
}
