import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('search prefers native commanderd and keeps Node only as explicit compatibility fallback', () => {
  const manager = read('packages/mcp-compat/src/search-manager.ts');
  const core = read('packages/mcp-compat/src/search-core.js');
  const filesystem = read('packages/mcp-compat/src/tools/filesystem.ts');
  const fallback = read('packages/jobs/src/node-search-fallback.js');
  const patterns = read('packages/jobs/src/search-pattern.js');
  assert.match(manager, /commanderd-native-preferred/);
  assert.match(manager, /COMMANDER_COMMANDERD_BIN/);
  assert.match(manager, /searchWithCommanderd/);
  assert.match(manager, /search-core\.js/);
  assert.match(manager, /node-transitional/);
  assert.match(manager, /throw err/);
  assert.match(filesystem, /getCanonicalAllowedDirs/);
  assert.match(filesystem, /outside allowedDirectories after canonicalization/);
  assert.match(filesystem, /if \(result\.isError\)/);
  assert.match(patterns, /unsupported regex construct/);
  assert.doesNotMatch(fallback, /catch \{[\s\S]*new RegExp\(esc/);
  assert.match(fallback, /entries\.sort\(compareNames\)/);
  assert.match(fallback, /assertSearchPattern/);
  assert.doesNotMatch(core, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(core, /spawn\(.*\brg\b/);
  assert.doesNotMatch(manager, /from ['"]@vscode\/ripgrep['"]/);
  assert.doesNotMatch(manager, /spawn\(.*\brg\b/);
  assert.match(core, /handle\.read\(/);
  assert.doesNotMatch(core, /handle\.readFile\(/);
});

test('commanderd owns embedded search and native snapshots; Node files remain compatibility', () => {
  const search = read('crates/commanderd/src/search.rs');
  const main = read('crates/commanderd/src/main.rs');
  const snap = read('crates/commanderd/src/snapshot.rs');
  const nodeSnap = read('packages/files/src/snapshot.js');
  assert.match(search, /NativeSearchEngine/);
  assert.match(search, /commanderd-native/);
  assert.match(search, /assert_portable_pattern/);
  assert.match(search, /normalize_max_results/);
  assert.match(search, /empty search pattern/);
  assert.match(main, /search-json/);
  assert.match(search, /node_modules/);
  assert.doesNotMatch(search, /TRANSITIONAL Node/);
  assert.match(snap, /NativeSnapshotStore/);
  assert.match(snap, /fn resolve_confined/);
  assert.match(snap, /content-addressed/);
  assert.match(snap, /fn revert_paths/);
  assert.match(snap, /BANNED_STATE_COMPONENTS/);
  assert.match(snap, /SNAPSHOT_PREFIX/);
  assert.doesNotMatch(snap, /native snapshot ownership is still pending/i);
  assert.match(nodeSnap, /export class SnapshotStore/);
});
