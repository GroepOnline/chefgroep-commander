import fs from 'node:fs/promises';
import path from 'node:path';
import { hashBuffer } from './hash.js';
import { StaleHashError } from './errors.js';

async function syncDirectory(directory) {
  const handle = await fs.open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function durableFile(file, content) {
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function displacedHash(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error('guarded revert requires a regular file');
  const handle = await fs.open(file, 'r');
  try {
    await handle.sync();
    return hashBuffer(await handle.readFile());
  } finally {
    await handle.close();
  }
}

export async function verifyGuardedRevert(recoveryRef, target, expectedHash) {
  if (typeof recoveryRef !== 'string' || !recoveryRef) return false;
  const intent = JSON.parse(await fs.readFile(recoveryRef, 'utf8'));
  if (intent.target !== target || intent.expected_hash !== expectedHash) return false;
  return (await displacedHash(intent.displaced)) === expectedHash;
}

/**
 * Loss prevention, not filesystem CAS/isolation. Keep the displaced inode even
 * after success: an already-open writer can still mutate it after publication.
 * All parent directories must be stable and trusted for the operation lifetime.
 */
export async function guardedRevert({ target, expectedHash, next, snapshotId, snapshotRoot }) {
  const parent = path.dirname(target);
  const recovery = await fs.mkdtemp(path.join(parent, '.commander-revert-'));
  const displaced = path.join(recovery, 'displaced');
  const staged = path.join(recovery, 'replacement');
  const intentPath = path.join(recovery, 'intent.json');
  const intent = {
    version: 1,
    snapshot_id: snapshotId,
    target,
    expected_hash: expectedHash,
    replacement_hash: next === null ? null : hashBuffer(next),
    displaced,
    replacement: next === null ? null : staged,
    recovery_ref: intentPath,
  };
  let moved = false;
  let published = false;
  try {
    if (next !== null) await durableFile(staged, next);
    await durableFile(intentPath, `${JSON.stringify(intent)}\n`);
    await syncDirectory(recovery);
    await syncDirectory(parent);

    // Discoverable from the applied snapshot even if the process dies before
    // returning a receipt. Immutable, unique entries avoid last-writer-wins.
    const indexRoot = path.join(snapshotRoot, 'recovery');
    const index = path.join(indexRoot, snapshotId);
    await fs.mkdir(index, { recursive: true, mode: 0o700 });
    await durableFile(
      path.join(index, `${path.basename(recovery)}.json`),
      `${JSON.stringify(intent)}\n`
    );
    await syncDirectory(index);
    await syncDirectory(indexRoot);
    await syncDirectory(snapshotRoot);

    try {
      await fs.rename(target, displaced);
      moved = true;
    } catch (error) {
      if (error.code !== 'ENOENT' || expectedHash !== null) throw error;
    }
    await syncDirectory(recovery);
    await syncDirectory(parent);
    const actual = moved ? await displacedHash(displaced) : null;
    if (actual !== expectedHash) throw new StaleHashError(target, expectedHash, actual);

    if (next !== null) {
      await fs.link(staged, target);
      published = true;
    } else {
      try {
        await fs.lstat(target);
        throw new Error('guarded revert conflict: target recreated during deletion');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    await syncDirectory(parent);
    // Observe late writes where possible, without claiming exclusion of fd writers.
    if (moved) {
      const lateHash = await displacedHash(displaced);
      if (lateHash !== expectedHash) throw new StaleHashError(target, expectedHash, lateHash);
    }
    return { pre_image_ref: intentPath };
  } catch (error) {
    if (moved && !published) {
      // Never overwrite a path recreated by another writer. The displaced inode
      // remains recoverable whether this no-clobber restoration succeeds or not.
      await fs.link(displaced, target).catch(() => {});
      await syncDirectory(parent).catch(() => {});
    }
    error.evidence = { code: error.code ?? 'REVERT_CONFLICT', pre_image_ref: intentPath };
    throw error;
  }
}
