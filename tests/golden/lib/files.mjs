import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function hashContent(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export async function readText(file) {
  const content = await fs.readFile(file, 'utf8');
  return { content, hash: hashContent(content) };
}

export async function writeText(file, content) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${file}.commander-tmp-${process.pid}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
  return { hash: hashContent(content) };
}

export async function exactReplace(file, search, replace, { expectedHash, expectedCount = 1 } = {}) {
  const current = await readText(file);
  if (expectedHash && current.hash !== expectedHash) {
    const err = new Error('stale writer: expected_hash mismatch');
    err.code = 'STALE_HASH';
    throw err;
  }
  const parts = current.content.split(search);
  const count = parts.length - 1;
  if (count !== expectedCount) {
    const err = new Error(`occurrence count ${count} != ${expectedCount}`);
    err.code = 'OCCURRENCE';
    err.count = count;
    throw err;
  }
  const next = parts.join(replace);
  return writeText(file, next);
}

export async function recursiveSearch(root, regex, { maxHits = 200 } = {}) {
  const hits = [];
  async function walk(dir) {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of ents) {
      if (hits.length >= maxHits) return;
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(p);
      else {
        let text;
        try {
          text = await fs.readFile(p, 'utf8');
        } catch {
          continue;
        }
        const re = regex instanceof RegExp ? regex : new RegExp(regex);
        if (re.test(text)) hits.push(p);
      }
    }
  }
  await walk(root);
  return hits;
}
