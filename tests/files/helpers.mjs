import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileEngine } from '../../packages/files/src/index.js';

export async function withEngine(fn, extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'che-165-'));
  const work = path.join(root, 'work');
  const snaps = path.join(root, 'snaps');
  const home = path.join(root, 'home');
  await fs.mkdir(work);
  await fs.mkdir(snaps);
  await fs.mkdir(home);
  const engine = new FileEngine({
    allowedDirectories: extra.allowedDirectories ?? [work],
    snapshotDir: snaps,
    cwd: work,
    home,
  });
  try {
    return await fn({ engine, work, snaps, home, root });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
