import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function shardEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test('node built-in test shards cover fixture files exactly once', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'node-test-shard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
  for (const name of names) {
    writeFileSync(
      path.join(dir, `${name}.test.mjs`),
      `import test from 'node:test'; test('${name}', () => {});\n`
    );
  }
  const files = names.map((name) => `${name}.test.mjs`);
  const seen = [];
  for (const shard of [1, 2, 3]) {
    const result = spawnSync(
      process.execPath,
      ['--test', `--test-shard=${shard}/3`, '--test-reporter', 'spec', ...files],
      { cwd: dir, env: shardEnv(), encoding: 'utf8', timeout: 20_000 }
    );
    assert.equal(result.status, 0, result.stderr);
    for (const name of names) {
      if (result.stdout.includes(`✔ ${name} `)) seen.push(name);
    }
  }
  assert.deepEqual([...seen].sort(), [...names].sort());
  assert.equal(new Set(seen).size, seen.length, 'no fixture file may run in two shards');
});
