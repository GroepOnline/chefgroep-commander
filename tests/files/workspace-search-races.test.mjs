import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  FileEngine,
  WorkspaceGuard,
  WorkspaceTransactionEngine,
} from '../../packages/files/src/index.js';
import { LeaseRegistry } from '../../packages/jobs/src/index.js';
import { Policy } from '../../packages/policy/src/index.js';

const SEARCH_CAP = 512 * 1024;

async function setup(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-workspace-search-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'repo');
  await fs.mkdir(root);
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 'test@example.invalid'],
    ['config', 'user.name', 'Commander Test'],
  ]) {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const file = path.join(root, 'candidate.txt');
  await fs.writeFile(file, 'original content\n');
  for (const args of [
    ['add', '.'],
    ['commit', '-qm', 'initial'],
  ]) {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const tx = new WorkspaceTransactionEngine({
    fileEngine: new FileEngine({
      allowedDirectories: [root],
      snapshotDir: path.join(parent, 'snapshots'),
      cwd: root,
      policy: Policy.sandboxed({ allowedDirectories: [root] }),
    }),
    workspaceGuard: new WorkspaceGuard({ leases: new LeaseRegistry() }),
  });
  return { parent, root, file, tx };
}

function observeHandles(t, file, decorate = () => {}) {
  const open = fs.open.bind(fs);
  const handles = [];
  t.mock.method(fs, 'open', async (target, ...args) => {
    const handle = await open(target, ...args);
    if (target === file) {
      handles.push(handle);
      decorate(handle);
    }
    return handle;
  });
  return handles;
}

test('workspace search bounds the actual read when a regular file grows after metadata', async (t) => {
  const { root, file, tx } = await setup(t);
  let grew = false;
  const grow = async (stat) => {
    if (!grew) {
      grew = true;
      await fs.writeFile(file, `${'x'.repeat(SEARCH_CAP)}after-the-limit\n`);
    }
    return stat;
  };
  // Cover the same real mutation after either pathname stat (old code) or
  // descriptor stat. The contents are larger only after metadata was observed.
  const stat = fs.stat.bind(fs);
  t.mock.method(fs, 'stat', async (target, ...args) => {
    const info = await stat(target, ...args);
    return target === file ? grow(info) : info;
  });
  let bytesRead = 0;
  const handles = observeHandles(t, file, (handle) => {
    const descriptorStat = handle.stat.bind(handle);
    t.mock.method(handle, 'stat', async (...args) => grow(await descriptorStat(...args)));
    const read = handle.read.bind(handle);
    t.mock.method(handle, 'read', async (buffer, offset, length, position) => {
      assert.ok(buffer.length <= SEARCH_CAP + 1);
      const result = await read(buffer, offset, length, position);
      bytesRead += result.bytesRead;
      return result;
    });
  });
  const result = await tx.search({ root, query: 'after-the-limit' });
  assert.equal(grew, true, 'the concurrent growth was exercised');
  assert.deepEqual(result.matches, [], 'an over-limit file must not contribute matches');
  assert.equal(bytesRead, SEARCH_CAP + 1, 'only the bounded overflow sentinel is read');
  assert.ok(
    handles.every((handle) => handle.fd === -1),
    'overflow closes the descriptor'
  );
});

test('workspace search refuses a leaf symlink substituted after path validation', async (t) => {
  const { parent, root, file, tx } = await setup(t);
  const outside = path.join(parent, 'outside.txt');
  await fs.writeFile(outside, 'outside-policy-marker\n');
  const lstat = fs.lstat.bind(fs);
  let swapped = false;
  t.mock.method(fs, 'lstat', async (target, ...args) => {
    const stat = await lstat(target, ...args);
    if (target === file && !swapped) {
      swapped = true;
      await fs.unlink(file);
      await fs.symlink(outside, file);
    }
    return stat;
  });
  const result = await tx.search({ root, query: 'outside-policy-marker' });
  assert.equal(swapped, true);
  assert.deepEqual(result.matches, [], 'the substituted leaf must not cross the read policy');
  assert.equal(await fs.readFile(outside, 'utf8'), 'outside-policy-marker\n');
});

test('workspace search rejects a previously visited ancestor directory swapped for an outside symlink', async (t) => {
  const { parent, root, tx } = await setup(t);
  const subDir = path.join(root, 'sub');
  const outsideDir = path.join(parent, 'outside-dir');
  await fs.mkdir(subDir);
  await fs.mkdir(outsideDir);

  // Create more files than SEARCH_CONCURRENCY (24) so later candidates in `sub/`
  // are guaranteed to be resolved after the directory swap completes.
  for (let i = 0; i < 25; i += 1) {
    const name = `${String(i).padStart(2, '0')}.txt`;
    await fs.writeFile(path.join(subDir, name), 'safe-content\n');
    await fs.writeFile(path.join(outsideDir, name), 'safe-content\n');
  }
  await fs.writeFile(path.join(subDir, 'z-after-swap.txt'), 'safe-content\n');
  await fs.writeFile(path.join(outsideDir, 'z-after-swap.txt'), 'outside-ancestor-secret\n');

  const origLstat = fs.lstat.bind(fs);
  let swapped = false;
  let swapPromise = null;
  t.mock.method(fs, 'lstat', async (target, ...args) => {
    const stat = await origLstat(target, ...args);
    if (target === subDir && !swapped) {
      swapped = true;
      swapPromise = (async () => {
        await fs.rm(subDir, { recursive: true, force: true });
        await fs.symlink(outsideDir, subDir);
      })();
      await swapPromise;
    } else if (swapPromise) {
      await swapPromise;
    }
    return stat;
  });

  const result = await tx.search({ root, query: 'outside-ancestor-secret' });
  assert.equal(swapped, true, 'the ancestor directory swap must be exercised');
  assert.deepEqual(
    result.matches,
    [],
    'files under a directory swapped for an outside symlink must not be read'
  );
});

test('workspace search does not wait for a FIFO substituted after path validation', async (t) => {
  const { parent, root, file } = await setup(t);
  // Use an owned child with a deadline: the regressed blocking open must fail
  // the test rather than leave the test runner waiting for a FIFO writer.
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { execFileSync } from 'node:child_process';
    import { FileEngine, WorkspaceGuard, WorkspaceTransactionEngine } from ${JSON.stringify(new URL('../../packages/files/src/index.js', import.meta.url).href)};
    import { LeaseRegistry } from ${JSON.stringify(new URL('../../packages/jobs/src/index.js', import.meta.url).href)};
    import { Policy } from ${JSON.stringify(new URL('../../packages/policy/src/index.js', import.meta.url).href)};
    const { root, file, snapshots } = JSON.parse(process.argv[1]);
    const lstat = fs.lstat.bind(fs);
    let swapped = false;
    fs.lstat = async (target, ...args) => {
      const stat = await lstat(target, ...args);
      if (target === file && !swapped) {
        swapped = true;
        await fs.unlink(file);
        execFileSync('mkfifo', [file]);
      }
      return stat;
    };
    const handles = [];
    const open = fs.open.bind(fs);
    fs.open = async (...args) => {
      const handle = await open(...args);
      if (args[0] === file) handles.push(handle);
      return handle;
    };
    const tx = new WorkspaceTransactionEngine({
      fileEngine: new FileEngine({ allowedDirectories: [root], snapshotDir: snapshots, cwd: root, policy: Policy.sandboxed({ allowedDirectories: [root] }) }),
      workspaceGuard: new WorkspaceGuard({ leases: new LeaseRegistry() }),
    });
    const result = await tx.search({ root, query: 'anything' });
    assert.equal(swapped, true);
    assert.deepEqual(result.matches, []);
    assert.ok(handles.every((handle) => handle.fd === -1));
    process.stdout.write('fifo-rejected-and-closed\\n');
  `;
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      script,
      JSON.stringify({ root, file, snapshots: path.join(parent, 'fifo-snapshots') }),
    ],
    {
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    }
  );
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'fifo-rejected-and-closed\n');
});

test('workspace search accepts the byte boundary across short descriptor reads', async (t) => {
  const { root, file, tx } = await setup(t);
  const marker = 'byte-boundary-marker';
  await fs.writeFile(file, `${'x'.repeat(SEARCH_CAP - Buffer.byteLength(marker))}${marker}`);
  await fs.writeFile(path.join(root, 'too-large.txt'), `${'x'.repeat(SEARCH_CAP)}${marker}`);
  let reads = 0;
  const handles = observeHandles(t, file, (handle) => {
    const read = handle.read.bind(handle);
    t.mock.method(handle, 'read', async (buffer, offset, length, position) => {
      reads += 1;
      return read(buffer, offset, Math.min(length, 4093), position);
    });
  });
  const result = await tx.search({ root, query: marker });
  assert.deepEqual(
    result.matches.map((match) => match.path),
    ['candidate.txt']
  );
  assert.ok(reads > 1, 'partial reads must be continued to the bounded EOF');
  assert.ok(
    handles.every((handle) => handle.fd === -1),
    'success closes the descriptor'
  );
});

test('workspace search closes its descriptor when a read fails', async (t) => {
  const { root, file, tx } = await setup(t);
  const failure = Object.assign(new Error('injected read failure'), { code: 'EIO' });
  const handles = observeHandles(t, file, (handle) => {
    t.mock.method(handle, 'read', async () => {
      throw failure;
    });
  });
  await assert.rejects(tx.search({ root, query: 'original' }), (error) => error === failure);
  assert.ok(handles.length > 0);
  assert.ok(
    handles.every((handle) => handle.fd === -1),
    'failure closes the descriptor'
  );
});
