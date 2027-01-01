export { FileEngine } from './engine.js';
export { SnapshotStore } from './snapshot.js';
export { atomicWriteFile, fsyncParentDir, readText, readTextIfExists } from './atomic-write.js';
export { hashContent, hashBuffer } from './hash.js';
export { applyExactReplace, countOccurrences } from './edit.js';
export { textDiff } from './diff.js';
export {
  AllowlistError,
  FileEngineError,
  OccurrenceError,
  SnapshotNotFoundError,
  SnapshotPathError,
  StaleHashError,
} from './errors.js';
export {
  BANNED_HOME_STATE_DIRS,
  assertAllowed,
  assertIsolatedStatePath,
  isPathAllowed,
  pathTouchesBannedHomeState,
  resolvePath,
} from './paths.js';
export {
  WorkspaceGuard,
  WorkspaceError,
  WorkspaceChangedError,
  inspectWorkspace,
  refreshWorkspaceStatus,
  assertWorkspaceFingerprint,
} from './workspace-guard.js';
export { WorkspaceTransactionEngine, WorkspaceTransactionError } from './workspace-transaction.js';
