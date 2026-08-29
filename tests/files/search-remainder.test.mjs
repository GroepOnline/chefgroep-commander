import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('search stays TRANSITIONAL Node; no @vscode/ripgrep or rg spawn', () => {
  const manager = read('packages/mcp-compat/src/search-manager.ts');
  const core = read('packages/mcp-compat/src/search-core.js');
  assert.match(manager, /TRANSITIONAL/);
  assert.match(manager, /CHE-165/);
  assert.match(manager, /search-core\.js/);
  assert.doesNotMatch(manager, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(manager, /spawn\(.*\brg\b/);
  assert.doesNotMatch(core, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(core, /spawn\(.*\brg\b/);
  assert.match(manager, /SEARCH_BACKEND/);
  assert.match(manager, /node-transitional/);
  assert.match(core, /handle\.read\(/);
  assert.doesNotMatch(core, /handle\.readFile\(/);
});

test('commanderd builds natively while search/snapshot remain transitional', () => {
  const search = read('crates/commanderd/src/search.rs');
  const snap = read('crates/commanderd/src/snapshot.rs');
  const lib = read('crates/commanderd/src/lib.rs');
  const cargo = read('crates/commanderd/Cargo.toml');
  assert.match(search, /TRANSITIONAL Node/);
  assert.match(search, /CHE-201/);
  assert.match(snap, /native snapshot ownership is still pending/i);
  assert.match(lib, /CHE-201/);
  assert.match(cargo, /name = "commanderd"/);
});
