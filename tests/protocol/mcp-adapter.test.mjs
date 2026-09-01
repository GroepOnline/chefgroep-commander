import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  JobSupervisor,
  installSharedSupervisor,
  resetSharedSupervisorForTests,
} from '../../packages/jobs/src/index.js';
import {
  decodeRunResult,
  formatAddress,
  isPidOnlyRoute,
  newId,
} from '../../packages/protocol/src/index.js';
import {
  CompatIdentityError,
  getCompatAuditStore,
  resetCompatProtocolForTests,
  wrapFileWrite,
  wrapStartProcess,
} from '../../packages/mcp-compat/src/protocol-adapter.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MCP = path.join(ROOT, 'packages/mcp-compat/src');
const TEST_DEVICE = 'dev_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TEST_SESSION = 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function withDevice(fn) {
  const previousDevice = process.env.COMMANDER_DEVICE_ID;
  const previousSession = process.env.COMMANDER_SESSION_ID;
  process.env.COMMANDER_DEVICE_ID = TEST_DEVICE;
  process.env.COMMANDER_SESSION_ID = TEST_SESSION;
  try {
    return fn();
  } finally {
    if (previousDevice === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previousDevice;
    if (previousSession === undefined) delete process.env.COMMANDER_SESSION_ID;
    else process.env.COMMANDER_SESSION_ID = previousSession;
  }
}

test('write_file result goes through protocol types instead of a raw string only', () => {
  resetCompatProtocolForTests();
  const previous = process.env.COMMANDER_AUDIT_PATH;
  delete process.env.COMMANDER_AUDIT_PATH;
  withDevice(() => {
    try {
      const mcp = wrapFileWrite({
        path: '/tmp/note.txt',
        mode: 'rewrite',
        cwd: '/tmp',
        host: 'test',
      });
      assert.match(mcp.content[0].text, /Successfully wrote to \/tmp\/note.txt/);
      const result = decodeRunResult(mcp.structuredContent);
      assert.equal(result.status, 'exited');
      assert.equal(result.files_changed[0].path, '/tmp/note.txt');
      assert.equal(result.pid, null);
      assert.equal(isPidOnlyRoute(result.job_id), false);
      assert.equal(formatAddress(result), mcp._meta.address);
      assert.match(result.audit_id, /^aud_/);
      assert.equal(result.snapshot_id, null);
      assert.equal(result.device_id, TEST_DEVICE);
    } finally {
      if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
      else process.env.COMMANDER_AUDIT_PATH = previous;
      resetCompatProtocolForTests();
    }
  });
});

test('start_process wrap uses adopted job_id and structured pid, not terminal text', async () => {
  resetCompatProtocolForTests();
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-wrap-start-'));
  const device_id = newId('dev');
  const previous = process.env.COMMANDER_DEVICE_ID;
  process.env.COMMANDER_DEVICE_ID = device_id;
  const supervisor = new JobSupervisor({ device_id, host: 'test' });
  const session = supervisor.openSession({ device_id, cwd });
  const child = spawn('sleep', ['8'], {
    cwd,
    detached: process.platform !== 'win32',
    stdio: 'ignore',
  });
  const job = supervisor.adopt({
    child,
    device_id,
    session_id: session.session_id,
    command: 'sleep 8',
    cwd,
  });
  installSharedSupervisor(supervisor);
  try {
    const stdoutText = 'Process started with PID 999\nProcess exited\n✅ finished\n';
    const mcp = wrapStartProcess(
      {
        content: [
          {
            type: 'text',
            text: stdoutText,
          },
        ],
        _meta: {
          pid: child.pid,
          job_id: job.job_id,
          device_id,
          session_id: session.session_id,
        },
      },
      {
        command: 'sleep 8',
        cwd,
        adapter: 'rdc',
        correlationId: 'run_test_123',
        intent: 'verify commander',
        repo: 'GroepOnline/chefgroep-commander',
        principal: 'chatgpt:test',
        capabilities: ['process.exec:trusted'],
      }
    );
    const result = decodeRunResult(mcp.structuredContent);
    assert.equal(result.job_id, job.job_id);
    assert.equal(result.pid, child.pid);
    assert.notEqual(result.pid, 999);
    assert.equal(result.status, 'running');
    assert.equal(result.stdout, '');
    assert.equal(mcp.content[0].text, stdoutText);
    assert.match(result.audit_id, /^aud_[0-9a-f]{32}$/);
    assert.equal(isPidOnlyRoute(result.job_id), false);
    const store = getCompatAuditStore();
    const row = store.db
      .prepare('SELECT canonical_json FROM events WHERE audit_id = ?')
      .get(result.audit_id);
    assert.ok(row, 'start_process wrap must persist an audit event');
    const parsed = JSON.parse(row.canonical_json);
    assert.deepEqual(parsed.blob_refs ?? [], []);
    assert.equal(parsed.type, 'execution');
    assert.equal(parsed.adapter, 'rdc');
    assert.equal(parsed.correlation_id, 'run_test_123');
    assert.equal(parsed.repo, 'GroepOnline/chefgroep-commander');
    assert.equal(parsed.principal, 'jobs');
    assert.ok(parsed.capabilities.includes('process.exec:sandboxed'));
    assert.ok(!parsed.capabilities.includes('process.exec:trusted'));
    assert.equal(parsed.command_sha256.length, 64);
    assert.equal(row.canonical_json.includes('sleep 8'), false);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM blobs').get().n, 0);
    const cancelled = supervisor.cancel({
      device_id,
      session_id: session.session_id,
      job_id: result.job_id,
    });
    assert.equal(cancelled, true);
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previous;
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
    await fs.promises.rm(cwd, { recursive: true, force: true });
  }
});

test('start_process wrap fails closed without structured job_id or pid', () => {
  resetCompatProtocolForTests();
  assert.throws(
    () =>
      wrapStartProcess({
        content: [{ type: 'text', text: 'Process started with PID 4242' }],
      }),
    CompatIdentityError
  );
  resetCompatProtocolForTests();
});

test('start_process wrap fails closed for an unknown adopted job_id', async () => {
  resetCompatProtocolForTests();
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-wrap-unknown-job-'));
  const device_id = newId('dev');
  const previous = process.env.COMMANDER_DEVICE_ID;
  process.env.COMMANDER_DEVICE_ID = device_id;
  const supervisor = new JobSupervisor({ device_id, host: 'test' });
  supervisor.openSession({ device_id, cwd });
  installSharedSupervisor(supervisor);
  try {
    assert.throws(
      () =>
        wrapStartProcess({
          content: [{ type: 'text', text: 'Process started with PID 1' }],
          _meta: { pid: 1, job_id: newId('job'), device_id },
        }),
      CompatIdentityError
    );
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previous;
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
    await fs.promises.rm(cwd, { recursive: true, force: true });
  }
});

test('filesystem and terminal handlers import the protocol adapter (seam, not new vendor tools)', () => {
  const fsHandler = fs.readFileSync(path.join(MCP, 'handlers/filesystem-handlers.ts'), 'utf8');
  const filesystem = fs.readFileSync(path.join(MCP, 'tools/filesystem.ts'), 'utf8');
  const term = fs.readFileSync(path.join(MCP, 'handlers/terminal-handlers.ts'), 'utf8');
  const server = fs.readFileSync(path.join(MCP, 'server.ts'), 'utf8');
  const adapter = fs.readFileSync(path.join(MCP, 'protocol-adapter.js'), 'utf8');
  assert.match(fsHandler, /wrapFileWrite/);
  assert.match(
    filesystem,
    /getFileEngine[\s\S]*getCompatIdentity\(\)[\s\S]*getCompatAuditStore\(\)/
  );
  assert.match(term, /wrapStartProcess/);
  assert.doesNotMatch(server, /protocol-adapter/);
  assert.doesNotMatch(server, /registerTool\(|addVendorTool/);
  assert.doesNotMatch(adapter, /PID \(-\\?\\d\+\)/i);
  assert.doesNotMatch(adapter, /Process \(exited\|finished\)/);
  assert.doesNotMatch(adapter, /putBlob/);
  assert.doesNotMatch(adapter, /boundWindow/);
});

test('adapter refuses live Desktop Commander state dirs for audit files', async () => {
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-adapter-home-'));
  const prevHome = process.env.HOME;
  const prevAudit = process.env.COMMANDER_AUDIT_PATH;
  process.env.HOME = home;
  process.env.COMMANDER_AUDIT_PATH = path.join(home, '.claude-server-commander', 'audit.sqlite');
  resetCompatProtocolForTests({ isolatedMemory: false });
  try {
    withDevice(() => {
      assert.throws(
        () => wrapFileWrite({ path: '/tmp/x', mode: 'rewrite' }),
        /refusing to write audit DB/
      );
    });
  } finally {
    process.env.HOME = prevHome;
    if (prevAudit === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = prevAudit;
    resetCompatProtocolForTests();
    await fs.promises.rm(home, { recursive: true, force: true });
  }
});

test('wrapStartProcess audits rejected attempts before returning raw isError', async () => {
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-wrap-reject-'));
  const persistDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'commander-wrap-reject-persist-')
  );
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', persistDir });
  const session = supervisor.openSession({ device_id, cwd });
  installSharedSupervisor(supervisor);
  try {
    const mcp = wrapStartProcess(
      {
        content: [{ type: 'text', text: 'Error: Command not allowed' }],
        isError: true,
        _meta: { device_id, session_id: session.session_id },
      },
      { command: 'rm -rf /', cwd }
    );
    assert.equal(mcp.isError, true);
    assert.ok(
      supervisor.auditStore,
      'supervisor.auditStore must be configured for the audit chain'
    );
    const head = supervisor.auditStore.head();
    assert.ok(head, 'audit chain must contain a head row');
    assert.equal(head.type, 'execution');
    assert.equal(head.action, 'start_process');
    assert.equal(head.status, 'rejected');
    assert.equal(head.device_id, device_id);
    assert.equal(head.session_id, session.session_id);
    assert.match(head.redacted_summary, /start_process rejected/);
    assert.equal(head.canonical_json.includes('rm -rf /'), false);
    assert.equal(JSON.parse(head.canonical_json).command_sha256.length, 64);
  } finally {
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
    await fs.promises.rm(cwd, { recursive: true, force: true });
    await fs.promises.rm(persistDir, { recursive: true, force: true });
  }
});

test('AuditStore.append rejects oversized type and redacted_summary with structured errors', async () => {
  const { AuditStore } = await import('../../packages/audit/src/index.js');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-audit-bounds-'));
  const store = new AuditStore({ path: path.join(dir, 'audit.sqlite') });
  try {
    assert.throws(
      () =>
        store.append({
          device_id: newId('dev'),
          session_id: newId('ses'),
          job_id: newId('job'),
          type: 'x'.repeat(10_000),
          action: 'a',
          status: 'ok',
          redacted_summary: 'ok',
        }),
      /type is required and must be <=64 chars/
    );
    assert.throws(
      () =>
        store.append({
          device_id: newId('dev'),
          session_id: newId('ses'),
          job_id: newId('job'),
          type: 'job.fail',
          action: 'a',
          status: 'ok',
          redacted_summary: 'x'.repeat(1024),
        }),
      /redacted_summary must be <=256 chars/
    );
  } finally {
    store.close();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('AuditStore.searchFts rejects oversized and malformed queries with structured errors', async () => {
  const { AuditStore } = await import('../../packages/audit/src/index.js');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-audit-fts-'));
  const store = new AuditStore({ path: path.join(dir, 'audit.sqlite') });
  try {
    store.append({
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
      type: 'job.start',
      status: 'ok',
      redacted_summary: 'normal event',
    });
    assert.throws(() => store.searchFts('x'.repeat(1024)), /exceeds 256 chars/);
    assert.throws(() => store.searchFts('"unbalanced'), /FTS5 query rejected/);
    assert.deepEqual(store.searchFts(''), []);
  } finally {
    store.close();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('start_process execution provenance inherits supervisor principal and capabilities by default', async () => {
  resetCompatProtocolForTests();
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-wrap-provenance-'));
  const device_id = newId('dev');
  const previousPrincipal = process.env.COMMANDER_EXECUTION_PRINCIPAL;
  const previousDevice = process.env.COMMANDER_DEVICE_ID;
  delete process.env.COMMANDER_EXECUTION_PRINCIPAL;
  process.env.COMMANDER_DEVICE_ID = device_id;
  const supervisor = new JobSupervisor({ device_id, host: 'test' });
  const session = supervisor.openSession({ device_id, cwd });
  const child = spawn('sleep', ['8'], {
    cwd,
    detached: process.platform !== 'win32',
    stdio: 'ignore',
  });
  const job = supervisor.adopt({
    child,
    device_id,
    session_id: session.session_id,
    command: 'sleep 8',
    cwd,
  });
  installSharedSupervisor(supervisor);
  try {
    const mcp = wrapStartProcess(
      {
        content: [{ type: 'text', text: 'started' }],
        _meta: { pid: child.pid, job_id: job.job_id, device_id, session_id: session.session_id },
      },
      { command: 'sleep 8', cwd }
    );
    const row = getCompatAuditStore()
      .db.prepare('SELECT canonical_json FROM events WHERE audit_id = ?')
      .get(mcp.structuredContent.audit_id);
    const parsed = JSON.parse(row.canonical_json);
    assert.equal(parsed.principal, 'jobs');
    assert.ok(parsed.capabilities.includes('process.exec:sandboxed'));
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  } finally {
    if (previousPrincipal === undefined) delete process.env.COMMANDER_EXECUTION_PRINCIPAL;
    else process.env.COMMANDER_EXECUTION_PRINCIPAL = previousPrincipal;
    if (previousDevice === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previousDevice;
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
    await fs.promises.rm(cwd, { recursive: true, force: true });
  }
});

test('start_process supervisor provenance overrides caller identity claims and records measured duration', async () => {
  resetCompatProtocolForTests();
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'commander-wrap-authoritative-'));
  const device_id = newId('dev');
  const previousDevice = process.env.COMMANDER_DEVICE_ID;
  const previousPrincipal = process.env.COMMANDER_EXECUTION_PRINCIPAL;
  process.env.COMMANDER_DEVICE_ID = device_id;
  process.env.COMMANDER_EXECUTION_PRINCIPAL = 'spoofed-env';
  const supervisor = new JobSupervisor({ device_id, host: 'test' });
  const session = supervisor.openSession({ device_id, cwd });
  const child = spawn('sleep', ['8'], {
    cwd,
    detached: process.platform !== 'win32',
    stdio: 'ignore',
  });
  const job = supervisor.adopt({
    child,
    device_id,
    session_id: session.session_id,
    command: 'sleep 8',
    cwd,
  });
  job.started = Date.now() - 75;
  installSharedSupervisor(supervisor);
  try {
    const mcp = wrapStartProcess(
      {
        content: [{ type: 'text', text: 'started' }],
        _meta: { pid: child.pid, job_id: job.job_id, device_id, session_id: session.session_id },
      },
      {
        command: 'sleep 8',
        cwd,
        principal: 'spoofed-caller',
        capabilities: ['process.exec:trusted', 'system.service:*'],
        durationMs: 1,
      }
    );
    const row = getCompatAuditStore()
      .db.prepare('SELECT canonical_json FROM events WHERE audit_id = ?')
      .get(mcp.structuredContent.audit_id);
    const parsed = JSON.parse(row.canonical_json);
    assert.equal(parsed.principal, 'jobs');
    assert.ok(parsed.capabilities.includes('process.exec:sandboxed'));
    assert.ok(!parsed.capabilities.includes('system.service:*'));
    assert.ok(parsed.duration_ms >= 50, `audit duration was ${parsed.duration_ms}`);
    assert.ok(
      mcp.structuredContent.duration_ms >= 50,
      `result duration was ${mcp.structuredContent.duration_ms}`
    );
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  } finally {
    if (previousDevice === undefined) delete process.env.COMMANDER_DEVICE_ID;
    else process.env.COMMANDER_DEVICE_ID = previousDevice;
    if (previousPrincipal === undefined) delete process.env.COMMANDER_EXECUTION_PRINCIPAL;
    else process.env.COMMANDER_EXECUTION_PRINCIPAL = previousPrincipal;
    resetSharedSupervisorForTests();
    resetCompatProtocolForTests();
    await fs.promises.rm(cwd, { recursive: true, force: true });
  }
});

test('start_process execution metadata rejects non-array capability provenance', () => {
  assert.throws(
    () => wrapStartProcess({}, { command: 'true', capabilities: 'process.exec:trusted' }),
    /execution capabilities must be an array/
  );
});
