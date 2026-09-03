#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA_VERSION = 'canary-parity/v1';
const MANIFEST_VERSION = 'canary-runtime/v1';
const SHA40 = /^[0-9a-f]{40}$/;
const DIGEST64 = /^[0-9a-f]{64}$/;
const REQUIRED = [
  'initialize',
  'tools.list',
  'files.read_write',
  'search',
  'machine.run',
  'machine.task',
  'restart_reconnect',
  'security_matrix',
];
const TASK_AGENTS = new Set(['cursor', 'codex', 'cline']);

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeText(value) {
  return String(value ?? '')
    .replace(/(ghp_|github_pat_|sk-|cfat_|token=)[A-Za-z0-9._-]+/gi, '$1[redacted]')
    .slice(0, 240);
}

function loopbackUrl(value) {
  const url = new URL(value);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('commander_url_not_loopback');
  if (url.protocol !== 'http:') throw new Error('commander_url_must_use_http');
  return url;
}

export class HttpMcpClient {
  constructor(url, { timeoutMs = 10_000 } = {}) {
    this.url = loopbackUrl(url);
    this.timeoutMs = timeoutMs;
    this.sessionId = null;
    this.id = 0;
  }
  async call(method, params = {}) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error('http_probe_timeout');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    const json = await response.json();
    this.sessionId ||= response.headers.get('mcp-session-id');
    if (!response.ok || json.error)
      throw new Error(json.error?.data?.code || json.error?.message || `http_${response.status}`);
    return json.result;
  }
  async reconnect() {
    this.sessionId = null;
    return this.initialize();
  }
  initialize() {
    return this.call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'commander-canary-http', version: '1' },
    });
  }
}

export class StdioMcpClient {
  constructor(command, args = [], options = {}) {
    if (!path.isAbsolute(command)) throw new Error('stdio_command_must_be_absolute');
    this.child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.id = 0;
    this.pending = new Map();
    this.buffer = '';
    const rejectPending = (reason) => {
      for (const [id, pending] of this.pending) {
        this.pending.delete(id);
        pending.reject(new Error(reason));
      }
    };
    this.child.once('error', (error) =>
      rejectPending(`stdio_spawn_failed:${safeText(error.message)}`)
    );
    this.child.once('exit', (code, signal) =>
      rejectPending(`stdio_exited:${code ?? signal ?? 'unknown'}`)
    );
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      for (;;) {
        const newline = this.buffer.indexOf('\n');
        if (newline < 0) break;
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        message.error
          ? pending.reject(new Error(message.error.data?.code || message.error.message))
          : pending.resolve(message.result);
      }
    });
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('stdio_probe_timeout'));
      }, 10_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  initialize() {
    return this.call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'commander-canary-stdio', version: '1' },
    });
  }
  close() {
    if (!this.child.killed) this.child.kill('SIGTERM');
  }
}

function validate(options) {
  const failures = [];
  for (const [key, regex] of [
    ['releaseSha', SHA40],
    ['artifactDigest', DIGEST64],
    ['rollbackSha', SHA40],
    ['rollbackDigest', DIGEST64],
    ['nativeDigest', DIGEST64],
  ]) {
    if (!regex.test(options[key] || ''))
      failures.push(`missing_or_invalid_${key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}`);
  }
  for (const key of [
    'activatedPath',
    'deviceId',
    'runtimeConfig',
    'policyCapabilities',
    'workspace',
  ])
    if (!options[key])
      failures.push(`missing_${key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}`);
  if (!TASK_AGENTS.has(options.taskAgent || 'codex')) failures.push('invalid_task_agent');
  return failures;
}

export async function collectRuntimeEvidence(options, clients) {
  const actions = new Map(REQUIRED.map((id) => [id, { id, result: 'skipped', detail: 'not_run' }]));
  const failures = validate(options);
  const record = async (id, fn) => {
    if (failures.length) return;
    try {
      await fn();
      actions.set(id, { id, result: 'pass', detail: 'probe_completed' });
    } catch (error) {
      const reason = safeText(error.message);
      failures.push(`${id}:${reason}`);
      actions.set(id, { id, result: 'fail', detail: reason });
    }
  };
  const http = clients?.http;
  const stdio = clients?.stdio;
  if (!failures.length && (!http || !stdio)) failures.push('both_client_paths_required');
  await record('initialize', async () => {
    await http.initialize();
    await stdio.initialize();
  });
  await record('tools.list', async () => {
    const [a, b] = await Promise.all([http.call('tools/list'), stdio.call('tools/list')]);
    for (const listed of [a, b])
      if (!Array.isArray(listed.tools) || !listed.tools.length)
        throw new Error('empty_tool_catalog');
  });
  const tool = (name, args) =>
    http.call('tools/call', { name, arguments: { device_id: options.deviceId, ...args } });
  let workspaceFingerprint;
  let restoreFingerprint;
  let leaseId;
  let snapshotId;
  await record('files.read_write', async () => {
    const claimed = await tool('machine.workspace', {
      action: 'claim',
      root: options.workspace,
      owner_id: 'canary-runtime',
    });
    workspaceFingerprint = claimed.structuredContent.workspace.fingerprint;
    leaseId = claimed.structuredContent.lease.lease_id;
    const snap = await tool('machine.workspace', {
      action: 'snapshot',
      root: options.workspace,
      owner_id: 'canary-runtime',
      lease_id: leaseId,
      expected_fingerprint: workspaceFingerprint,
      paths: [options.probeFile],
    });
    snapshotId = snap.structuredContent.snapshot_id;
    const read = await tool('machine.workspace', {
      action: 'read',
      root: options.workspace,
      path: options.probeFile,
      max_bytes: 1024,
    });
    const original = read.structuredContent.content;
    if (typeof original !== 'string' || original.length > 900)
      throw new Error('probe_file_not_bounded_text');
    const patched = await tool('machine.workspace', {
      action: 'patch',
      root: options.workspace,
      owner_id: 'canary-runtime',
      lease_id: leaseId,
      expected_fingerprint: workspaceFingerprint,
      path: options.probeFile,
      old_string: original,
      new_string: `${original}\ncommander-canary-probe\n`,
    });
    restoreFingerprint = patched.structuredContent.workspace.fingerprint;
  });
  await record('search', async () => {
    await tool('machine.workspace', {
      action: 'search',
      root: options.workspace,
      query: options.probeNeedle,
    });
  });
  await record('machine.run', async () => {
    const result = await tool('machine.run', {
      executable: process.execPath,
      argv: ['-e', "process.stdout.write('canary-ok')"],
      wait: 'exit',
    });
    if (result.structuredContent?.stdout !== 'canary-ok') throw new Error('unexpected_run_result');
  });
  await record('machine.task', async () => {
    const result = await tool('machine.task', {
      action: 'run',
      agent_type: options.taskAgent || 'codex',
      prompt: 'Return exactly: canary-task-ok',
      cwd: options.workspace,
      timeout_ms: 10_000,
    });
    if (result.structuredContent?.status !== 'done') throw new Error('task_not_done');
  });
  await record('restart_reconnect', async () => {
    await http.reconnect();
    await http.call('tools/list');
  });
  await record('security_matrix', async () => {
    let denied = false;
    try {
      await tool('machine.workspace', {
        action: 'read',
        root: path.dirname(options.workspace),
        path: path.basename(options.workspace),
      });
    } catch (error) {
      denied = /POLICY_DENIED/.test(error.message);
    }
    if (!denied) throw new Error('filesystem_policy_did_not_deny');
  });
  if (snapshotId && restoreFingerprint && leaseId) {
    try {
      await tool('machine.workspace', {
        action: 'revert',
        root: options.workspace,
        owner_id: 'canary-runtime',
        lease_id: leaseId,
        expected_fingerprint: restoreFingerprint,
        snapshot_id: snapshotId,
      });
    } catch (error) {
      failures.push(`probe_restore_failed:${safeText(error.message)}`);
    }
  }
  const contractActions = [...actions.values()];
  if (contractActions.some((a) => a.result !== 'pass'))
    failures.push('incomplete_behavioral_evidence');
  return {
    schema_version: SCHEMA_VERSION,
    result: failures.length ? 'fail' : 'pass',
    fail_reasons: [...new Set(failures)],
    release: {
      source_sha: options.releaseSha,
      artifact_digest: options.artifactDigest,
      native_component_digest: options.nativeDigest,
      activated_path: options.activatedPath,
      protocol_schema_version: 'v1',
      runtime_config_fingerprint: digest(options.runtimeConfig),
      policy_capability_fingerprint: digest(options.policyCapabilities),
      device_id: options.deviceId,
      test_manifest_version: MANIFEST_VERSION,
    },
    rollback: { source_sha: options.rollbackSha, artifact_digest: options.rollbackDigest },
    host: { architecture: os.arch(), commander_host: new URL(options.httpUrl).hostname },
    client_paths: ['chatgpt:loopback-http', 'local-agent:stdio'],
    contract_actions: contractActions,
    vendor_service_mutated: false,
    vendor_service_state: 'unknown',
    ignored_difference_classes: [],
  };
}

function parse(argv) {
  const out = {};
  const names = new Set([
    'release-sha',
    'artifact-digest',
    'rollback-sha',
    'rollback-digest',
    'native-digest',
    'activated-path',
    'device-id',
    'runtime-config',
    'policy-capabilities',
    'workspace',
    'probe-file',
    'probe-needle',
    'http-url',
    'stdio-command',
    'task-agent',
    'out',
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!names.has(key) || argv[i + 1] == null) throw new Error(`invalid_argument:${argv[i]}`);
    out[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[i + 1];
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let stdio;
  try {
    const options = parse(process.argv.slice(2));
    loopbackUrl(options.httpUrl);
    stdio = new StdioMcpClient(options.stdioCommand, [], {
      cwd: options.workspace,
      env: process.env,
    });
    const artifact = await collectRuntimeEvidence(options, {
      http: new HttpMcpClient(options.httpUrl),
      stdio,
    });
    const text = `${JSON.stringify(artifact, null, 2)}\n`;
    if (options.out) await fs.writeFile(path.resolve(options.out), text, { mode: 0o600 });
    process.stdout.write(text);
    process.exitCode = artifact.result === 'pass' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`${safeText(error.message)}\n`);
    process.exitCode = 1;
  } finally {
    stdio?.close();
  }
}
