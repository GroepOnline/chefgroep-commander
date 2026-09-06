import fs from 'node:fs';
import path from 'node:path';
import { OPERATION_STATES } from './model.js';

function safeExecutionId(value) {
  const id = String(value || '');
  if (!/^[A-Za-z0-9:._-]{1,160}$/.test(id)) {
    throw new Error('invalid execution_id for persistence');
  }
  return id;
}

function fsyncDirectory(dirPath) {
  try {
    const fd = fs.openSync(dirPath, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Best effort on filesystems that cannot fsync directories.
  }
}

export class ExecutionLedger {
  constructor({ persistDir } = {}) {
    if (typeof persistDir !== 'string' || !persistDir)
      throw new Error('ExecutionLedger requires persistDir');
    this.persistDir = path.resolve(persistDir);
    fs.mkdirSync(this.persistDir, { recursive: true, mode: 0o700 });
  }
  fileFor(executionId) {
    return path.join(this.persistDir, `${safeExecutionId(executionId)}.json`);
  }

  save(snapshot) {
    const file = this.fileFor(snapshot?.execution_id);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    const payload = `${JSON.stringify(snapshot, null, 2)}\n`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    fsyncDirectory(this.persistDir);
    return file;
  }

  load(executionId) {
    const file = this.fileFor(executionId);
    if (!fs.existsSync(file)) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const validOperations =
      Array.isArray(value?.operations) &&
      value.operations.every(
        (item) =>
          item &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          typeof item.operation_id === 'string' &&
          item.operation_id.length > 0 &&
          OPERATION_STATES.includes(item.state)
      );
    if (value?.schema_version !== 1 || value?.execution_id !== executionId || !validOperations) {
      throw new Error('execution ledger is structurally invalid');
    }
    return value;
  }
}
