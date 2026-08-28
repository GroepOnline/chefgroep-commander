import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('search prefers native commanderd and keeps Node only as explicit compatibility fallback', () => {
  const manager = read('packages/mcp-compat/src/search-manager.ts');
  const fallback = read('packages/jobs/src/node-search-fallback.js');
  assert.match(manager, /commanderd-native-preferred/);
  assert.match(manager, /COMMANDER_COMMANDERD_BIN/);
  assert.match(manager, /searchWithCommanderd/);
  assert.match(manager, /searchInProcess/);
  assert.match(manager, /node-in-process/);
  assert.match(manager, /truncated: Boolean\(fallback\.truncated\)/);
  assert.match(manager, /timedOut: Boolean\(fallback\.timedOut\)/);
  assert.match(fallback, /entries\.sort\(compareNames\)/);
  assert.match(fallback, /assertSearchPattern/);
  assert.doesNotMatch(manager, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(manager, /spawn\(.*\brg\b/);
});

test('commanderd owns embedded search while snapshot remains the separate remainder', () => {
  const search = read('crates/commanderd/src/search.rs');
  const main = read('crates/commanderd/src/main.rs');
  const snap = read('crates/commanderd/src/snapshot.rs');
  assert.match(search, /NativeSearchEngine/);
  assert.match(search, /commanderd-native/);
  assert.match(search, /empty search pattern/);
  assert.match(main, /search-json/);
  assert.match(search, /node_modules/);
  assert.doesNotMatch(search, /TRANSITIONAL Node/);
  assert.match(snap, /native snapshot ownership is still pending/i);
});
