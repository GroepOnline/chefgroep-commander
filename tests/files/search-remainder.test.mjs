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
  assert.match(manager, /TRANSITIONAL/);
  assert.match(manager, /CHE-165/);
  assert.doesNotMatch(manager, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(manager, /spawn\(.*\brg\b/);
  assert.match(manager, /SEARCH_BACKEND/);
  assert.match(manager, /node-transitional/);
});

test('commanderd search/snapshot stubs document the Node remainder (no cargo on joep)', () => {
  const search = read('crates/commanderd/src/search.rs');
  const snap = read('crates/commanderd/src/snapshot.rs');
  const lib = read('crates/commanderd/src/lib.rs');
  assert.match(search, /TRANSITIONAL Node/);
  assert.match(search, /do not cargo build on laptop `joep`/i);
  assert.match(snap, /content-addressed/);
  assert.match(lib, /CHE-165/);
});
