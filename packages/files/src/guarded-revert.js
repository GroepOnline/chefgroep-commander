import { constants as fsConstants } from 'node:fs';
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
  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await fs.open(file, openFlags);
  } catch (err) {
    if (err?.code === 'ELOOP') throw new Error('guarded revert requires a regular file');
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('guarded revert requires a regular file');
    await handle.sync();
    return hashBuffer(await handle.readFile());
  } finally {
    await handle.close();
  }
}

function isContainedDisplacedPath(displacedPath, target) {
  if (typeof displacedPath !== 'string' || !displacedPath || typeof target !== 'string' || !target) {
    return false;
  }
  const parentDir = path.resolve(path.dirname(target));
  const resolved = path.resolve(displacedPath);
  const recoveryDir = path.dirname(resolved);
  if (path.basename(resolved) !== 'displaced') return false;
  if (!path.basename(recoveryDir).startsWith('.commander-revert-')) return false;
  return path.dirname(recoveryDir) === parentDir;
}

export async function verifyGuardedRevert(recoveryRef, target, expectedHash) {
  if (typeof recoveryRef !== 'string' || !recoveryRef) return false;
  const intent = JSON.parse(await fs.readFile(recoveryRef, 'utf8'));
  if (intent.target !== target || intent.expected_hash !== expectedHash) return false;
  if (!isContainedDisplacedPath(intent.displaced, target)) return false;
  return (await displacedHash(intent.displaced)) === expectedHash;
}

async function persistRecovery(intent, next, recovery, parent, snapshotRoot) {
  if (next !== null) await durableFile(intent.replacement, next);
  await durableFile(intent.recovery_ref, `${JSON.stringify(intent)}\n`);
  await syncDirectory(recovery);
  await syncDirectory(parent);

  // Discoverable from the applied snapshot even if the process dies before
  // returning a receipt. Immutable, unique entries avoid last-writer-wins.
  const indexRoot = path.join(snapshotRoot, 'recovery');
  const index = path.join(indexRoot, intent.snapshot_id);
  await fs.mkdir(index, { recursive: true, mode: 0o700 });
  await durableFile(
    path.join(index, `${path.basename(recovery)}.json`),
    `${JSON.stringify(intent)}\n`
  );
  await syncDirectory(index);
  await syncDirectory(indexRoot);
  await syncDirectory(snapshotRoot);
}

async function displaceTarget(target, displaced, expectedHash) {
  try {
    await fs.rename(target, displaced);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT' || expectedHash !== null) throw error;
    return false;
  }
}

async function publishReplacement(staged, target, next) {
  if (next !== null) {
    await fs.link(staged, target);
    return true;
  }
  try {
    await fs.lstat(target);
    throw new Error('guarded revert conflict: target recreated during deletion');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return false;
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
    await persistRecovery(intent, next, recovery, parent, snapshotRoot);
    moved = await displaceTarget(target, displaced, expectedHash);
    await syncDirectory(recovery);
    await syncDirectory(parent);
    const actual = moved ? await displacedHash(displaced) : null;
    if (actual !== expectedHash) throw new StaleHashError(target, expectedHash, actual);

    published = await publishReplacement(staged, target, next);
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
