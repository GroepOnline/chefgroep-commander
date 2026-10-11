import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isPathAllowed } from '../../packages/files/src/paths.js';
import {
  MAX_SEARCH_FILE_BYTES,
  isUnderRoot,
  walkSearch,
} from '../../packages/mcp-compat/src/search-core.js';

function tmpRoot() {
  return process.env.TMPDIR || path.join(os.homedir(), 'tmp');
}

async function withCorpus(fn) {
  await fs.mkdir(tmpRoot(), { recursive: true });
  const root = await fs.mkdtemp(path.join(tmpRoot(), 'search-core-'));
  try {
    await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function makeValidate(root) {
  const allowed = [root];
  return async (p) => {
    const real = await fs.realpath(p);
    if (!isPathAllowed(real, allowed)) {
      throw new Error(`denied:${p}`);
    }
    return real;
  };
}

test('isUnderRoot accepts filesystem root without weakening path boundaries', () => {
  assert.equal(isUnderRoot('/', '/'), true);
  assert.equal(isUnderRoot('/tmp/child', '/'), true);
  assert.equal(isUnderRoot('/tmp/rootish', '/tmp/root'), false);
  assert.equal(isUnderRoot('/tmp/root/child', '/tmp/root'), true);
});

test('content search finds needles under the root and skips node_modules', async () => {
  await withCorpus(async (root) => {
    await fs.mkdir(path.join(root, 'sub'));
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(root, 'keep.txt'), 'alpha\nCHE_NEEDLE\nomega\n');
    await fs.writeFile(path.join(root, 'sub', 'nested.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, 'other.txt'), 'nothing\n');
    await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'hidden.txt'), 'CHE_NEEDLE\n');

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      ignoreCase: true,
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 2);
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => r.file.startsWith(root)));
    assert.ok(results.every((r) => !r.file.includes(`${path.sep}node_modules${path.sep}`)));
  });
});

test('symlink pointing outside allowed root is skipped', async () => {
  await withCorpus(async (root) => {
    const outside = await fs.mkdtemp(path.join(tmpRoot(), 'search-core-out-'));
    try {
      const secret = path.join(outside, 'secret.txt');
      await fs.writeFile(secret, 'CHE_NEEDLE\n');
      await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');
      await fs.symlink(secret, path.join(root, 'escape.txt'));

      const { results, totalMatches } = await walkSearch({
        rootPath: root,
        pattern: 'CHE_NEEDLE',
        searchType: 'content',
        ignoreCase: true,
        maxResults: 50,
        validatePath: makeValidate(root),
      });

      assert.equal(totalMatches, 1);
      assert.equal(results[0].file, await fs.realpath(path.join(root, 'inside.txt')));
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test('directory symlink pointing outside allowed root is skipped', async () => {
  await withCorpus(async (root) => {
    const outside = await fs.mkdtemp(path.join(tmpRoot(), 'search-core-out-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'CHE_NEEDLE\n');
      await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');
      await fs.symlink(outside, path.join(root, 'escape-dir'));

      const { results, totalMatches } = await walkSearch({
        rootPath: root,
        pattern: 'CHE_NEEDLE',
        searchType: 'content',
        ignoreCase: true,
        maxResults: 50,
        validatePath: makeValidate(root),
      });

      assert.equal(totalMatches, 1);
      assert.equal(results[0].file, await fs.realpath(path.join(root, 'inside.txt')));
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test('symlink outside search root is skipped even when the wider allowlist permits it', async () => {
  await withCorpus(async (root) => {
    const outside = await fs.mkdtemp(path.join(tmpRoot(), 'search-core-allowed-out-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'CHE_NEEDLE\n');
      await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');
      await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'));

      const { results, totalMatches } = await walkSearch({
        rootPath: root,
        pattern: 'CHE_NEEDLE',
        searchType: 'content',
        maxResults: 50,
        validatePath: makeValidate(tmpRoot()),
      });

      assert.equal(totalMatches, 1);
      assert.equal(results[0].file, await fs.realpath(path.join(root, 'inside.txt')));
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test('directory symlink inside the root still searches its children', async () => {
  await withCorpus(async (root) => {
    const hiddenTarget = path.join(root, '.target');
    await fs.mkdir(hiddenTarget);
    await fs.writeFile(path.join(hiddenTarget, 'nested.txt'), 'CHE_NEEDLE\n');
    await fs.symlink(hiddenTarget, path.join(root, 'linkdir'));

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      ignoreCase: true,
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results.length, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(hiddenTarget, 'nested.txt')));
  });
});

test('duplicate in-root directory symlinks visit each canonical dir once', async () => {
  await withCorpus(async (root) => {
    const hiddenTarget = path.join(root, '.target');
    await fs.mkdir(hiddenTarget);
    await fs.writeFile(path.join(hiddenTarget, 'nested.txt'), 'CHE_NEEDLE\n');
    await fs.symlink(hiddenTarget, path.join(root, 'linkdir'));
    await fs.symlink(hiddenTarget, path.join(root, 'aliasdir'));

    const { results, totalMatches, dirsVisited } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results.length, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(hiddenTarget, 'nested.txt')));
    assert.equal(dirsVisited, 2);
  });
});

test('directory symlinks cannot bypass skipped directory names', async () => {
  await withCorpus(async (root) => {
    const gitDir = path.join(root, '.git');
    await fs.mkdir(gitDir);
    await fs.writeFile(path.join(gitDir, 'secret.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');
    await fs.symlink(gitDir, path.join(root, 'gitlink'));

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(root, 'inside.txt')));
  });
});

test('canonical path components prune aliases into skipped directories', async () => {
  await withCorpus(async (root) => {
    const gitTarget = path.join(root, '.git', 'objects');
    const modulesTarget = path.join(root, 'node_modules', 'pkg');
    await fs.mkdir(gitTarget, { recursive: true });
    await fs.mkdir(modulesTarget, { recursive: true });
    await fs.writeFile(path.join(gitTarget, 'secret.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(modulesTarget, 'secret.txt'), 'CHE_NEEDLE\n');
    await fs.symlink(gitTarget, path.join(root, 'git-alias'));
    await fs.symlink(modulesTarget, path.join(root, 'modules-alias'));
    await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.deepEqual(
      results.map((result) => result.file),
      [await fs.realpath(path.join(root, 'inside.txt'))]
    );
  });
});

test('ancestor directory symlink does not recurse indefinitely', async () => {
  await withCorpus(async (root) => {
    await fs.mkdir(path.join(root, 'sub'));
    await fs.writeFile(path.join(root, 'inside.txt'), 'CHE_NEEDLE\n');
    await fs.symlink(root, path.join(root, 'sub', 'back'));

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(root, 'inside.txt')));
  });
});

test('literalSearch still reports line hits after includes() prefilter', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'a.txt'), 'nope\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'xx CHE_NEEDLE yy\n');
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      literalSearch: true,
      ignoreCase: false,
      maxResults: 10,
      validatePath: makeValidate(root),
    });
    assert.equal(totalMatches, 1);
    assert.equal(results[0].line, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(root, 'b.txt')));
  });
});

test('literalSearch reports multiple matches on separate lines', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'multi.txt'), 'CHE_NEEDLE\nmiddle\nCHE_NEEDLE\n');
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      literalSearch: true,
      maxResults: 10,
      validatePath: makeValidate(root),
    });
    assert.equal(totalMatches, 2);
    assert.deepEqual(
      results.map((r) => r.line),
      [1, 3]
    );
  });
});

test('literalSearch reports one result per matching line', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'same-line.txt'), 'CHE_NEEDLE CHE_NEEDLE\nCHE_NEEDLE\n');
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      literalSearch: true,
      maxResults: 10,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 2);
    assert.deepEqual(
      results.map((result) => result.line),
      [1, 2]
    );
  });
});

test('expired deadline returns no matches', async () => {
  await withCorpus(async (root) => {
    for (let i = 0; i < 20; i += 1) {
      await fs.writeFile(path.join(root, `f${i}.txt`), 'CHE_NEEDLE\n');
    }
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 500,
      deadline: Date.now() - 1,
      validatePath: makeValidate(root),
    });
    assert.equal(totalMatches, 0);
    assert.equal(results.length, 0);
  });
});

test('deadline is rechecked after asynchronous path validation', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'needle.txt'), 'CHE_NEEDLE\n');
    const validatePath = async (candidate) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return fs.realpath(candidate);
    };

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 10,
      deadline: Date.now() + 5,
      validatePath,
    });

    assert.equal(totalMatches, 0);
    assert.equal(results.length, 0);
  });
});

test('maxResults caps matches', async () => {
  await withCorpus(async (root) => {
    for (let i = 0; i < 8; i += 1) {
      await fs.writeFile(path.join(root, `f${i}.txt`), `CHE_NEEDLE ${i}\n`);
    }
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 3,
      validatePath: makeValidate(root),
    });
    assert.equal(results.length, 3);
    assert.equal(totalMatches, 3);
  });
});

test('non-finite maxResults is rejected consistently with the shared search contract', async () => {
  await withCorpus(async (root) => {
    for (const maxResults of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await assert.rejects(
        walkSearch({
          rootPath: root,
          pattern: 'needle-',
          searchType: 'files',
          maxResults,
          validatePath: makeValidate(root),
        }),
        /invalid input: maxResults must be finite/
      );
    }
  });
});

test('includeHidden true still skips dot and dot-dot entries', async () => {
  await withCorpus(async (root) => {
    await fs.mkdir(path.join(root, 'sub'));
    await fs.writeFile(path.join(root, 'sub', 'needle.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, '.hidden.txt'), 'CHE_NEEDLE\n');

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      includeHidden: true,
      maxResults: 50,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 2);
    assert.ok(results.some((r) => r.file.endsWith(`${path.sep}.hidden.txt`)));
    assert.ok(results.some((r) => r.file.endsWith(`${path.sep}sub${path.sep}needle.txt`)));
  });
});

test('validatePath is enforced for regular files under a narrower allowlist', async () => {
  await withCorpus(async (root) => {
    const allowed = path.join(root, 'allowed');
    await fs.mkdir(allowed);
    await fs.writeFile(path.join(allowed, 'ok.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, 'blocked.txt'), 'CHE_NEEDLE\n');

    const validatePath = makeValidate(allowed);
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath,
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(allowed, 'ok.txt')));
  });
});

test('validatePath is enforced before descending into subdirectories', async () => {
  await withCorpus(async (root) => {
    const allowed = path.join(root, 'allowed');
    await fs.mkdir(allowed);
    await fs.mkdir(path.join(root, 'blocked'));
    await fs.writeFile(path.join(allowed, 'ok.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, 'blocked', 'secret.txt'), 'CHE_NEEDLE\n');

    const validatedPaths = [];
    const validateAllowed = makeValidate(allowed);
    const validatePath = async (candidate) => {
      validatedPaths.push(candidate);
      return validateAllowed(candidate);
    };
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      validatePath,
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(allowed, 'ok.txt')));
    assert.ok(validatedPaths.includes(path.join(root, 'blocked')));
    assert.ok(
      validatedPaths.every(
        (candidate) => !candidate.startsWith(path.join(root, 'blocked') + path.sep)
      )
    );
  });
});

test('search skips non-regular and oversized files before reading them', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'small.txt'), 'CHE_NEEDLE\n');
    await fs.writeFile(path.join(root, 'large.txt'), 'CHE_NEEDLE\n'.repeat(4));
    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      maxResults: 50,
      maxFileBytes: 16,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(root, 'small.txt')));
  });
});

test('content search fails closed when a regular file grows after its size check', async (t) => {
  await withCorpus(async (root) => {
    const file = path.join(root, 'growing.txt');
    await fs.writeFile(file, 'abcd');
    const grown = Buffer.from('abcdX');
    const originalOpen = fs.open.bind(fs);

    t.mock.method(fs, 'open', async (candidate, ...args) => {
      if (candidate !== file) return originalOpen(candidate, ...args);
      return {
        async stat() {
          return { isFile: () => true, size: 4 };
        },
        async read(buffer, offset, length, position) {
          const chunk = grown.subarray(position, position + length);
          chunk.copy(buffer, offset);
          return { bytesRead: chunk.length, buffer };
        },
        async close() {},
      };
    });

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'X',
      searchType: 'content',
      literalSearch: true,
      maxResults: 10,
      maxFileBytes: 16,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 0);
    assert.deepEqual(results, []);
  });
});

test('caller file-size overrides are always clamped to 16 MiB', async () => {
  await withCorpus(async (root) => {
    const file = path.join(root, 'over-limit.txt');
    const handle = await fs.open(file, 'w');
    try {
      await handle.truncate(MAX_SEARCH_FILE_BYTES + 'CHE_NEEDLE\n'.length);
      await handle.write('CHE_NEEDLE\n', MAX_SEARCH_FILE_BYTES);
    } finally {
      await handle.close();
    }

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      literalSearch: true,
      maxResults: 50,
      // A caller must not be able to turn the hard safety bound into an
      // unbounded read by supplying a larger value.
      maxFileBytes: Number.MAX_SAFE_INTEGER,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 0);
    assert.deepEqual(results, []);
  });
});

test('content search accepts the exact byte limit and rejects one byte over it', async () => {
  await withCorpus(async (root) => {
    const payload = `${'x'.repeat(8192)}\nCHE_NEEDLE\n`;
    const limit = Buffer.byteLength(payload);
    await fs.writeFile(path.join(root, 'exact.txt'), payload);
    await fs.writeFile(path.join(root, 'over.txt'), payload + 'x');

    const { results, totalMatches } = await walkSearch({
      rootPath: root,
      pattern: 'CHE_NEEDLE',
      searchType: 'content',
      literalSearch: true,
      maxFileBytes: limit,
      maxResults: 10,
      validatePath: makeValidate(root),
    });

    assert.equal(totalMatches, 1);
    assert.equal(results[0].file, await fs.realpath(path.join(root, 'exact.txt')));
  });
});
