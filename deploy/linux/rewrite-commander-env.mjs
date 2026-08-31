#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const [file, mode, value] = process.argv.slice(2);
if (!file || (mode !== 'native' && mode !== 'source')) {
  console.error('usage: rewrite-commander-env.mjs FILE native|source [bin-path]');
  process.exit(2);
}
if (mode === 'native' && !value) {
  console.error('native env rewrite requires a commanderd path');
  process.exit(2);
}

const original = fs.readFileSync(file, 'utf8');
let lines = original.split(/\r?\n/);
if (lines.length && lines[lines.length - 1] === '') lines = lines.slice(0, -1);
lines = lines.filter((line) => !line.startsWith('COMMANDER_COMMANDERD_BIN='));
if (mode === 'native') lines.push(`COMMANDER_COMMANDERD_BIN=${value}`);
const body = `${lines.join('\n')}\n`;

const dir = path.dirname(file);
const tmp = path.join(dir, `.env.${process.pid}.${Date.now()}.tmp`);
const fd = fs.openSync(tmp, 'w', 0o600);
try {
  fs.writeFileSync(fd, body);
  fs.fsyncSync(fd);
} finally {
  fs.closeSync(fd);
}
fs.renameSync(tmp, file);
try {
  const dirFd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(dirFd);
  } finally {
    fs.closeSync(dirFd);
  }
} catch {
  // Parent-dir fsync is best-effort on filesystems that reject it.
}
fs.chmodSync(file, 0o600);
