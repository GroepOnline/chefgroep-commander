import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MCP = path.join(ROOT, 'packages/mcp-compat/src');

test('improved-process-tools node spawn uses allowlisted env, not inherited process.env', () => {
  const src = fs.readFileSync(path.join(MCP, 'tools/improved-process-tools.ts'), 'utf8');
  assert.match(src, /spawn\(process\.execPath/);
  assert.match(src, /env:\s*buildChildEnv\(\)/);
  assert.doesNotMatch(src, /spawn\(process\.execPath[\s\S]{0,400}\.\.\.process\.env/);
});

test('executeNodeCode temp script is written owner-only (0600)', () => {
  const src = fs.readFileSync(path.join(MCP, 'tools/improved-process-tools.ts'), 'utf8');
  assert.match(src, /fs\.writeFile\(tempFile,\s*code,\s*\{[^}]*mode:\s*0o600/);
});

test('mcp-compat process tools address jobs by job_id; pid is a local lookup', () => {
  const tools = fs.readFileSync(path.join(MCP, 'tools/improved-process-tools.ts'), 'utf8');
  const processTools = fs.readFileSync(path.join(MCP, 'tools/process.ts'), 'utf8');
  const handlers = fs.readFileSync(path.join(MCP, 'handlers/terminal-handlers.ts'), 'utf8');
  assert.match(tools, /pickAddress/);
  assert.match(tools, /job_id/);
  assert.match(tools, /resolveHandle/);
  assert.match(processTools, /refusing cross-device kill/);
  assert.match(handlers, /startProcess\(args\)/);
  assert.match(handlers, /wrapStartProcess/);
  assert.doesNotMatch(handlers, /PID \(-\\?\\d\+\)/);
});

test('terminal-manager still uses buildChildEnv at spawn and process groups', () => {
  const tm = fs.readFileSync(path.join(MCP, 'terminal-manager.ts'), 'utf8');
  assert.match(tm, /function buildChildEnv/);
  assert.match(tm, /env: buildChildEnv\(\)/);
  assert.match(tm, /detached: process\.platform !== 'win32'/);
  assert.match(tm, /sessionsByJobId/);
  assert.match(tm, /getSharedSupervisor/);
  assert.match(tm, /supervisor\.adopt/);
  const identityIdx = tm.indexOf('const supervisor = getSharedSupervisor();');
  const spawnIdx = tm.indexOf('const childProcess = spawn(');
  const setStoreIdx = tm.indexOf('setCompatAuditStore');
  const getStoreIdx = tm.indexOf('getCompatAuditStore()');
  assert.ok(identityIdx >= 0 && spawnIdx > identityIdx, 'getSharedSupervisor must run before spawn');
  assert.ok(setStoreIdx >= 0 && setStoreIdx < spawnIdx, 'setCompatAuditStore must run before spawn');
  assert.ok(getStoreIdx >= 0 && getStoreIdx < spawnIdx, 'getCompatAuditStore must run before spawn');
  const resolveStart = tm.indexOf('resolveHandle(args:');
  const resolveEnd = tm.indexOf('forceTerminate(');
  const resolveBody = tm.slice(resolveStart, resolveEnd);
  assert.match(
    resolveBody,
    /if \(args\.job_id\) \{\s*const session = this\.sessionsByJobId\.get\(job\.job_id\);\s*return \{ job, session, pid: job\.pid as number, job_id: job\.job_id \};\s*\}/,
  );
  assert.doesNotMatch(tm, /env:\s*\{[^}]*\.\.\.process\.env/s);
});
