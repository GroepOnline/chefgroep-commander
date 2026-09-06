import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const packagesRoot = path.join(repoRoot, 'packages');

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(?:js|mjs|cjs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const sourceFiles = walk(packagesRoot).filter((file) => file.includes(`${path.sep}src${path.sep}`));
const forbiddenDependencyNames = /(?:cheffactory|chefshare|\bbrain\b|\bkater\b|\bherdr\b)/i;
const dependencyPattern = /(?:from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;

for (const file of sourceFiles) {
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(dependencyPattern)) {
    assert.equal(
      forbiddenDependencyNames.test(match[1]),
      false,
      `${path.relative(repoRoot, file)} imports ChefGroep product dependency ${match[1]}`,
    );
  }
}

const targetSource = sourceFiles
  .filter((file) => file.includes(`${path.sep}packages${path.sep}targets${path.sep}src${path.sep}`))
  .map((file) => fs.readFileSync(file, 'utf8'))
  .join('\n');

for (const forbidden of ['GroepOnline', 'company-control-github-grant', "'chef.lifecycle'", "'chef.profile'", "'chef.request_id'"]) {
  assert.equal(targetSource.includes(forbidden), false, `generic target source contains ChefGroep-specific invariant: ${forbidden}`);
}

console.log(JSON.stringify({
  ok: true,
  checked_source_files: sourceFiles.length,
  target_boundary: 'organization-neutral',
}, null, 2));
