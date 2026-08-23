import {
  applyExactReplace,
  atomicWriteFile,
  hashContent,
  readText,
} from '../../../packages/files/src/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';

export { hashContent, readText };

export async function writeText(file, content) {
  await atomicWriteFile(file, content);
  return { hash: hashContent(content) };
}

export async function exactReplace(file, search, replace, { expectedHash, expectedCount = 1 } = {}) {
  const current = await readText(file);
  if (expectedHash && current.hash !== expectedHash) {
    const err = new Error('stale writer: expected_hash mismatch');
    err.code = 'STALE_HASH';
    throw err;
  }
  const { next } = applyExactReplace(current.content, search, replace, expectedCount);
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
