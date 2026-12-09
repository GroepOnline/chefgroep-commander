import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('audited dependencies use public registry names and versions', () => {
  for (const path of ['package-lock.json', 'packages/mcp-cloudflare/package-lock.json']) {
    const lock = json(path);
    let audited = 0;
    for (const [location, entry] of Object.entries(lock.packages)) {
      // npm's bulk audit excludes the workspace root.
      if (location === '') continue;
      const name = entry.name ?? location.slice(location.lastIndexOf('node_modules/') + 13);
      const artifact = name.slice(name.lastIndexOf('/') + 1);
      assert.equal(typeof entry.version, 'string', `${path}: ${location} needs a version`);
      assert.equal(
        entry.resolved,
        `https://registry.npmjs.org/${name}/-/${artifact}-${entry.version}.tgz`,
        `${path}: ${location} must resolve to the public version sent to npm audit`
      );
      assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/, `${path}: ${location}`);
      audited += 1;
    }
    assert.ok(audited > 0, `${path}: audit must cover dependencies`);
  }
});

test('the retired private braces patch is replaced by its official registry release', () => {
  const manifest = json('package.json');
  const lock = json('package-lock.json');
  const braces = lock.packages['node_modules/braces'];
  assert.equal(manifest.dependencies.braces, '3.0.3');
  assert.equal(manifest.overrides.braces, '$braces');
  assert.equal(lock.packages[''].dependencies.braces, '3.0.3');
  assert.equal(braces.version, '3.0.3');
  assert.equal(braces.resolved, 'https://registry.npmjs.org/braces/-/braces-3.0.3.tgz');
  assert.equal(
    braces.integrity,
    'sha512-yQbXgO/OSZVD2IsiLlro+7Hf6Q18EJrKSEsdoMzKePKXct3gvD8oLcOQdIzGupr5Fj+EDe8gO/lxc1BzfMpxvA=='
  );
  const micromatch = lock.packages['node_modules/micromatch'];
  if (micromatch) {
    assert.equal(micromatch.dependencies.braces, '^3.0.3');
  } else {
    const consumers = Object.entries(lock.packages)
      .filter(([, entry]) => entry.dependencies?.micromatch !== undefined)
      .map(([location]) => location);
    assert.deepEqual(consumers, [], 'micromatch may only be absent when no dependency consumes it');
  }
  assert.equal(existsSync(new URL('patched-deps/braces-3.0.4-chef.0.tgz', root)), false);
});
