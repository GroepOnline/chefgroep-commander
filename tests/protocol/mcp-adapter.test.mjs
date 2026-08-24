import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decodeRunResult, formatAddress, isPidOnlyRoute } from '../../packages/protocol/src/index.js';
import {
  resetCompatProtocolForTests,
  wrapFileWrite,
  wrapStartProcess,
} from '../../packages/mcp-compat/src/protocol-adapter.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MCP = path.join(ROOT, 'packages/mcp-compat/src');

test('write_file result goes through protocol types instead of a raw string only', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  try {
    const mcp = wrapFileWrite({ path: '/tmp/note.txt', mode: 'rewrite', cwd: '/tmp', host: 'test' });
    assert.match(mcp.content[0].text, /Successfully wrote to \/tmp\/note.txt/);
    const result = decodeRunResult(mcp.structuredContent);
    assert.equal(result.status, 'exited');
    assert.equal(result.files_changed[0].path, '/tmp/note.txt');
    assert.equal(result.pid, null);
    assert.equal(isPidOnlyRoute(result.job_id), false);
    assert.equal(formatAddress(result), mcp._meta.address);
    assert.match(result.audit_id, /^aud_/);
    assert.equal(result.snapshot_id, null);
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previous;
    resetCompatProtocolForTests();
  }
});

test('start_process MCP text is wrapped with a device/session/job address; PID stays local', () => {
  resetCompatProtocolForTests();
  const raw = {
    content: [
      {
        type: 'text',
        text: 'Process started with PID 4242 (shell: /bin/sh)\nInitial output:\nhello',
      },
    ],
  };
  const mcp = wrapStartProcess(raw, { command: 'printf hello', cwd: '/tmp' });
  const result = decodeRunResult(mcp.structuredContent);
  assert.equal(result.pid, 4242);
  assert.equal(isPidOnlyRoute(result.job_id), false);
  assert.notEqual(result.job_id, '4242');
  assert.match(mcp._meta.address, new RegExp(`/${result.job_id}$`));
  assert.doesNotMatch(mcp._meta.address, /^4242$/);
  resetCompatProtocolForTests();
});

test('filesystem and terminal handlers import the protocol adapter (seam, not new vendor tools)', () => {
  const fsHandler = fs.readFileSync(path.join(MCP, 'handlers/filesystem-handlers.ts'), 'utf8');
  const term = fs.readFileSync(path.join(MCP, 'handlers/terminal-handlers.ts'), 'utf8');
  const server = fs.readFileSync(path.join(MCP, 'server.ts'), 'utf8');
  assert.match(fsHandler, /wrapFileWrite/);
  assert.match(term, /wrapStartProcess/);
  assert.doesNotMatch(server, /protocol-adapter/);
  assert.doesNotMatch(server, /registerTool\(|addVendorTool/);
});

test('adapter refuses live Desktop Commander state dirs for audit files', async () => {
  resetCompatProtocolForTests();
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-adapter-home-'));
  const prevHome = process.env.HOME;
  const prevAudit = process.env.COMMANDER_AUDIT_PATH;
  process.env.HOME = home;
  process.env.COMMANDER_AUDIT_PATH = path.join(home, '.claude-server-commander', 'audit.sqlite');
  try {
    assert.throws(() => wrapFileWrite({ path: '/tmp/x', mode: 'rewrite' }), /refusing to write audit DB/);
  } finally {
    process.env.HOME = prevHome;
    if (prevAudit === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = prevAudit;
    resetCompatProtocolForTests();
    await fs.promises.rm(home, { recursive: true, force: true });
  }
});
