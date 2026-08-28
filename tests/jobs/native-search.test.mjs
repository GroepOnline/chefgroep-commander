import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { searchWithCommanderd } from '../../packages/jobs/src/native-search.js';

test('native search bridge maps commanderd search-json without inheriting parent secrets', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-'));
  const binary = path.join(cwd, 'fake-commanderd');
  await fs.writeFile(binary, `#!/usr/bin/env node
let raw='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>raw+=c);process.stdin.on('end',()=>{const q=JSON.parse(raw);
process.stdout.write(JSON.stringify({results:[{file:q.rootPath+'/a.txt',line:2,match:'needle',type:'content'}],totalResults:1,runtime:4,truncated:false,timedOut:false,backend:'commanderd-native',secret:process.env.CHEF_NATIVE_SEARCH_SECRET||'',receivedTimeout:q.timeout}));});
`, { mode: 0o700 });
  process.env.CHEF_NATIVE_SEARCH_SECRET = 'must-not-inherit';
  try {
    const out = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 5,
    } });
    assert.equal(out.backend, 'commanderd-native');
    assert.equal(out.totalResults, 1);
    assert.equal(out.results[0].type, 'content');
    assert.equal(out.secret, '');
    assert.equal(out.receivedTimeout, 30_000);
  } finally {
    delete process.env.CHEF_NATIVE_SEARCH_SECRET;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('empty content pattern fails closed on the native search bridge', () => {
  assert.throws(
    () => searchWithCommanderd({
      commanderdPath: '/nonexistent/commanderd',
      request: { rootPath: '/tmp', pattern: '', searchType: 'content' },
    }),
    /invalid input: empty search pattern/,
  );
});
