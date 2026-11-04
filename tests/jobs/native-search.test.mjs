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

test('native search bridge sends a normalized integer maxResults to commanderd', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-limit-'));
  const binary = path.join(cwd, 'fake-commanderd-limit');
  await fs.writeFile(binary, `#!/usr/bin/env node
let raw='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>raw+=c);process.stdin.on('end',()=>{const q=JSON.parse(raw);
process.stdout.write(JSON.stringify({results:[],totalResults:0,runtime:1,truncated:false,timedOut:false,backend:'commanderd-native',receivedMax:q.maxResults}));});
`, { mode: 0o700 });
  try {
    const out = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 4.9,
    } });
    assert.equal(out.receivedMax, 4);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native search bridge clamps maxFileBytes to the facade ceiling', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-cap-'));
  const binary = path.join(cwd, 'fake-commanderd-cap');
  await fs.writeFile(binary, `#!/usr/bin/env node
let raw='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>raw+=c);process.stdin.on('end',()=>{const q=JSON.parse(raw);
process.stdout.write(JSON.stringify({results:[],totalResults:0,runtime:1,truncated:false,timedOut:false,backend:'commanderd-native',receivedCap:q.maxFileBytes}));});
`, { mode: 0o700 });
  try {
    const unlimited = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content',
    } });
    assert.equal(unlimited.receivedCap, 16 * 1024 * 1024);
    const oversized = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxFileBytes: Number.MAX_SAFE_INTEGER,
    } });
    assert.equal(oversized.receivedCap, 16 * 1024 * 1024);
    const small = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxFileBytes: 1024.9,
    } });
    assert.equal(small.receivedCap, 1024);
    const zero = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxFileBytes: 0,
    } });
    assert.equal(zero.receivedCap, 0);
  } finally {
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

test('native search bridge preserves multi-byte UTF-8 across chunk boundaries', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-utf8-'));
  const binary = path.join(cwd, 'fake-commanderd-utf8');
  const payload = JSON.stringify({
    results: [{ file: cwd + '/a.txt', line: 1, match: 'café-𝄞-naïf', type: 'content' }],
    totalResults: 1, runtime: 3, truncated: false, timedOut: false, backend: 'commanderd-native',
  });
  const bytes = Buffer.from(payload, 'utf8');
  const splitAt = bytes.indexOf(0xF0) + 2; // split inside the 4-byte '𝄞' char
  const c0 = JSON.stringify(Array.from(bytes.subarray(0, splitAt)));
  const c1 = JSON.stringify(Array.from(bytes.subarray(splitAt)));
  await fs.writeFile(binary, `#!/usr/bin/env node
const chunks = [${c0}, ${c1}];
process.stdin.on('data', () => {});
process.stdin.on('end', async () => {
  await new Promise(r => setTimeout(r, 5));
  process.stdout.write(Buffer.from(chunks[0]));
  await new Promise(r => setTimeout(r, 5));
  process.stdout.write(Buffer.from(chunks[1]));
});
`, { mode: 0o700 });
  try {
    const out = await searchWithCommanderd({ commanderdPath: binary, request: {
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 5,
    } });
    assert.equal(out.results[0].match, 'café-𝄞-naïf');
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native search bridge rejects nonzero exits instead of returning an empty success', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-error-'));
  const binary = path.join(cwd, 'fake-commanderd-error');
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stderr.write('native exploded'); process.exit(17);
`, { mode: 0o700 });
  try {
    await assert.rejects(
      () => searchWithCommanderd({ commanderdPath: binary, request: {
        rootPath: cwd, pattern: 'needle', searchType: 'content',
      } }),
      /commanderd search-json failed \(17\): native exploded/,
    );
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native search bridge rejects malformed successful output', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-search-malformed-'));
  const binary = path.join(cwd, 'fake-commanderd-malformed');
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ results: [], backend: 'commanderd-native' }));
`, { mode: 0o700 });
  try {
    await assert.rejects(
      () => searchWithCommanderd({ commanderdPath: binary, request: {
        rootPath: cwd, pattern: 'needle', searchType: 'content',
      } }),
      /invalid commanderd search response/,
    );
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
