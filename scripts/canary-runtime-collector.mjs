#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpMcpClient } from '../packages/mcp-compat/src/loopback-client.mjs';
export { HttpMcpClient };

const SCHEMA_VERSION = 'canary-parity/v1';
const MANIFEST_VERSION = 'canary-runtime/v3';
const CLIENT_PATHS = ['chatgpt:loopback-http', 'local-agent:stdio'];
const DEFAULT_TASK_TIMEOUT_MS = 60_000;
const MAX_TASK_TIMEOUT_MS = 300_000;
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
  return crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(value) ? value : String(value))
    .digest('hex');
}

function safeText(value) {
  const token = process.env.COMMANDER_MCP_TOKEN;
  const text = String(value ?? '');
  return (token ? text.split(token).join('[redacted]') : text)
    .replace(/(ghp_|github_pat_|sk-|cfat_|token=)[A-Za-z0-9._-]+/gi, '$1[redacted]')
    .slice(0, 240);
}

function loopbackUrl(value) {
  const url = new URL(value);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('commander_url_not_loopback');
  if (url.protocol !== 'http:') throw new Error('commander_url_must_use_http');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('commander_url_must_not_contain_credentials_or_query');
  return url;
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
    this.failure = null;
    const rejectPending = (reason) => {
      this.failure = reason;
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
    this.child.stdin.on('error', () => rejectPending('stdio_write_failed'));
    this.child.stderr.resume();
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      if (Buffer.byteLength(this.buffer) > 12 * 1024 * 1024) {
        rejectPending('stdio_response_too_large');
        this.child.kill('SIGTERM');
        return;
      }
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
          ? pending.reject(
              new Error(
                message.error.data?.code === 'POLICY_DENIED' &&
                  process.env.COMMANDER_MCP_TOKEN !== 'POLICY_DENIED'
                  ? 'POLICY_DENIED'
                  : 'stdio_rpc_error'
              )
            )
          : pending.resolve(message.result);
      }
    });
  }
  call(method, params = {}, { timeoutMs = 10_000 } = {}) {
    if (this.failure) return Promise.reject(new Error(this.failure));
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 310_000)
      return Promise.reject(new Error('invalid_stdio_timeout'));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('stdio_probe_timeout'));
      }, timeoutMs);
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
  reconnect() {
    return this.initialize();
  }
  async close() {
    if (!this.child.pid || this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 1_000);
      this.child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      this.child.kill('SIGTERM');
    });
  }
}

export async function activatedReleaseIdentity(activatedPath, expectedReleaseSha) {
  if (!path.isAbsolute(activatedPath || '') || !SHA40.test(expectedReleaseSha || ''))
    throw new Error('activated_release_identity_invalid');
  const root = await fs.realpath(activatedPath);
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(root, 'release-manifest.json'), 'utf8'));
  } catch {
    throw new Error('activated_release_manifest_invalid');
  }
  if (
    manifest?.product !== 'chefgroep-commander' ||
    ![1, 2].includes(manifest.schema_version) ||
    !SHA40.test(manifest.git_sha || '')
  )
    throw new Error('activated_release_manifest_invalid');
  if (manifest.git_sha !== expectedReleaseSha) throw new Error('activated_release_sha_mismatch');
  return { source_sha: manifest.git_sha, schema_version: manifest.schema_version };
}

export async function launcherIdentity(activatedPath, command) {
  if (!path.isAbsolute(activatedPath || '') || !path.isAbsolute(command || ''))
    throw new Error('launcher_paths_must_be_absolute');
  const root = await fs.realpath(activatedPath);
  const expected = path.join(root, 'packages/mcp-compat/bin/commander-stdio.mjs');
  const actual = await fs.realpath(command);
  if (actual !== expected) throw new Error('launcher_not_from_activated_release');
  const handle = await fs.open(actual, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  let launcherBytes;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !(stat.mode & 0o111)) throw new Error('launcher_not_executable');
    launcherBytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  const pkg = JSON.parse(
    await fs.readFile(path.join(root, 'packages/mcp-compat/package.json'), 'utf8')
  );
  if (pkg.name !== '@chefgroep/mcp-compat' || !/^\d+\.\d+\.\d+$/.test(pkg.version))
    throw new Error('launcher_package_identity_invalid');
  return { path: actual, sha256: digest(launcherBytes), version: pkg.version };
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
  const taskTimeout = options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
  if (!Number.isInteger(taskTimeout) || taskTimeout < 1_000 || taskTimeout > MAX_TASK_TIMEOUT_MS)
    failures.push('invalid_task_timeout_ms');
  const releaseIdentity = options.releaseIdentity;
  if (
    !releaseIdentity ||
    releaseIdentity.source_sha !== options.releaseSha ||
    ![1, 2].includes(releaseIdentity.schema_version)
  )
    failures.push('missing_or_invalid_activated_release_identity');
  const identity = options.launcherIdentity;
  if (
    !identity ||
    !path.isAbsolute(identity.path || '') ||
    !DIGEST64.test(identity.sha256 || '') ||
    !/^\d+\.\d+\.\d+$/.test(identity.version || '')
  )
    failures.push('missing_launcher_identity');
  return failures;
}

function createActionRecorder(actions, failures) {
  return async (id, fn) => {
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
}

function aggregateActions(clientActions) {
  return REQUIRED.map((id) => {
    const observations = [...clientActions.values()].map((actions) => actions.get(id));
    const failed = observations.find((action) => action.result === 'fail');
    if (failed) return { ...failed };
    if (observations.some((action) => action.result !== 'pass'))
      return { id, result: 'skipped', detail: 'not_completed_on_both_client_paths' };
    return { id, result: 'pass', detail: 'both_client_paths_completed' };
  });
}

export async function collectRuntimeEvidence(options, clients) {
  const clientActions = new Map(
    CLIENT_PATHS.map((clientPath) => [
      clientPath,
      new Map(REQUIRED.map((id) => [id, { id, result: 'skipped', detail: 'not_run' }])),
    ])
  );
  const failures = validate(options);
  const http = clients?.http;
  const stdio = clients?.stdio;
  const clientEntries = [
    [CLIENT_PATHS[0], http],
    [CLIENT_PATHS[1], stdio],
  ];
  if (!failures.length && (!http || !stdio)) failures.push('both_client_paths_required');
  // Prove both transports before any workspace mutation. Each observation is
  // recorded separately even when fail-closed sequencing skips the other path.
  for (const [clientPath, client] of clientEntries) {
    await createActionRecorder(clientActions.get(clientPath), failures)('initialize', () =>
      client.initialize()
    );
  }
  for (const [clientPath, client] of clientEntries) {
    await createActionRecorder(clientActions.get(clientPath), failures)('tools.list', async () => {
      const listed = await client.call('tools/list');
      if (
        !Array.isArray(listed.tools) ||
        !['machine.workspace', 'machine.run', 'machine.task'].every((name) =>
          listed.tools.some((tool) => tool.name === name)
        )
      )
        throw new Error('required_tools_missing');
    });
  }
  for (const [clientPath, client] of clientEntries) {
    const record = createActionRecorder(clientActions.get(clientPath), failures);
    const ownerId = `canary-runtime-${crypto.randomUUID()}`;
    const tool = async (name, args, callOptions) => {
      const result = await client.call(
        'tools/call',
        { name, arguments: { device_id: options.deviceId, ...args } },
        callOptions
      );
      if (result?.isError) throw new Error('mcp_tool_error');
      if (!result?.structuredContent || typeof result.structuredContent !== 'object')
        throw new Error('invalid_tool_result');
      return result;
    };
    let workspaceFingerprint;
    let restoreFingerprint;
    let leaseId;
    let snapshotId;
    let original;
    let patchAttempted = false;
    await record('files.read_write', async () => {
      const claimed = await tool('machine.workspace', {
        action: 'claim',
        root: options.workspace,
        owner_id: ownerId,
        ttl_ms: (options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS) + 120_000,
      });
      workspaceFingerprint = claimed.structuredContent.workspace.fingerprint;
      leaseId = claimed.structuredContent.lease.lease_id;
      if (!/^lease_[a-f0-9]{32}$/.test(leaseId || '')) throw new Error('invalid_claim_lease');
      if (!DIGEST64.test(workspaceFingerprint || '')) throw new Error('invalid_claim_fingerprint');
      const snap = await tool('machine.workspace', {
        action: 'snapshot',
        root: options.workspace,
        owner_id: ownerId,
        lease_id: leaseId,
        expected_fingerprint: workspaceFingerprint,
        paths: [options.probeFile],
      });
      snapshotId = snap.structuredContent.snapshot_id;
      if (!/^snap_[a-f0-9]{32}$/.test(snapshotId || '')) throw new Error('invalid_snapshot_id');
      const read = await tool('machine.workspace', {
        action: 'read',
        root: options.workspace,
        path: options.probeFile,
        max_bytes: 1024,
      });
      original = read.structuredContent.content;
      if (
        typeof original !== 'string' ||
        !original ||
        Buffer.byteLength(original) > 900 ||
        read.structuredContent.truncated !== false
      )
        throw new Error('probe_file_not_bounded_text');
      patchAttempted = true;
      const patched = await tool('machine.workspace', {
        action: 'patch',
        root: options.workspace,
        owner_id: ownerId,
        lease_id: leaseId,
        expected_fingerprint: workspaceFingerprint,
        path: options.probeFile,
        old_string: original,
        new_string: `${original}\ncommander-canary-probe\n`,
      });
      restoreFingerprint = patched.structuredContent.workspace.fingerprint;
      if (!DIGEST64.test(restoreFingerprint || '')) throw new Error('invalid_restore_fingerprint');
      if (patched.structuredContent.mutation?.applied !== true)
        throw new Error('probe_patch_not_applied');
      const verified = await tool('machine.workspace', {
        action: 'read',
        root: options.workspace,
        path: options.probeFile,
        max_bytes: 1024,
      });
      if (
        verified.structuredContent.truncated !== false ||
        verified.structuredContent.content !== `${original}\ncommander-canary-probe\n`
      )
        throw new Error('probe_patch_readback_mismatch');
    });
    await record('search', async () => {
      const result = await tool('machine.workspace', {
        action: 'search',
        root: options.workspace,
        query: options.probeNeedle,
      });
      if (
        !Array.isArray(result.structuredContent.matches) ||
        !result.structuredContent.matches.some(
          (match) =>
            match.path === options.probeFile &&
            typeof match.text === 'string' &&
            match.text.includes(options.probeNeedle)
        )
      )
        throw new Error('probe_search_match_missing');
    });
    await record('machine.run', async () => {
      const result = await tool('machine.run', {
        executable: process.execPath,
        argv: ['-e', "process.stdout.write('canary-ok')"],
        wait: 'exit',
      });
      if (
        result.structuredContent?.stdout !== 'canary-ok' ||
        result.structuredContent.status !== 'exited' ||
        result.structuredContent.exit_code !== 0
      )
        throw new Error('unexpected_run_result');
    });
    await record('machine.task', async () => {
      const result = await tool(
        'machine.task',
        {
          action: 'run',
          agent_type: options.taskAgent || 'codex',
          prompt: 'Return exactly: canary-task-ok',
          cwd: options.workspace,
          timeout_ms: options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
        },
        { timeoutMs: (options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS) + 5_000 }
      );
      if (result.structuredContent?.status !== 'done') throw new Error('task_not_done');
      if (result.structuredContent?.result?.stdout?.trim() !== 'canary-task-ok')
        throw new Error('unexpected_task_result');
    });
    await record('restart_reconnect', async () => {
      await client.reconnect();
      await client.call('tools/list');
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
        denied = error.message === 'POLICY_DENIED';
      }
      if (!denied) throw new Error('filesystem_policy_did_not_deny');
    });
    if (patchAttempted && !DIGEST64.test(restoreFingerprint || '')) {
      failures.push('probe_restore_failed:missing_restore_metadata');
    } else if (patchAttempted && snapshotId && restoreFingerprint && leaseId) {
      try {
        const reverted = await tool('machine.workspace', {
          action: 'revert',
          root: options.workspace,
          owner_id: ownerId,
          lease_id: leaseId,
          expected_fingerprint: restoreFingerprint,
          snapshot_id: snapshotId,
        });
        if (reverted.structuredContent.mutation?.applied !== true)
          throw new Error('probe_revert_not_applied');
        const restored = await tool('machine.workspace', {
          action: 'read',
          root: options.workspace,
          path: options.probeFile,
          max_bytes: 1024,
        });
        if (
          restored.structuredContent.truncated !== false ||
          restored.structuredContent.content !== original
        )
          throw new Error('probe_restore_readback_mismatch');
      } catch (error) {
        failures.push(`probe_restore_failed:${safeText(error.message)}`);
      }
    }
    if (leaseId) {
      try {
        await tool('machine.workspace', {
          action: 'release',
          root: options.workspace,
          owner_id: ownerId,
          lease_id: leaseId,
        });
      } catch (error) {
        failures.push(`probe_lease_release_failed:${safeText(error.message)}`);
      }
    }
  }
  const contractActions = aggregateActions(clientActions);
  if (contractActions.some((a) => a.result !== 'pass'))
    failures.push('incomplete_behavioral_evidence');
  return {
    schema_version: SCHEMA_VERSION,
    result: failures.length ? 'fail' : 'pass',
    fail_reasons: [...new Set(failures)],
    release: {
      source_sha: options.releaseIdentity?.source_sha ?? options.releaseSha,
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
    client_paths: [...CLIENT_PATHS],
    client_results: Object.fromEntries(
      [...clientActions].map(([clientPath, actions]) => [clientPath, [...actions.values()]])
    ),
    collector: {
      task_timeout_ms: options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      stdio_launcher: options.launcherIdentity ?? null,
    },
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
    'task-timeout-ms',
    'out',
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!names.has(key) || argv[i + 1] == null) throw new Error(`invalid_argument:${argv[i]}`);
    out[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] =
      key === 'task-timeout-ms' ? Number(argv[i + 1]) : argv[i + 1];
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let stdio;
  try {
    const options = parse(process.argv.slice(2));
    loopbackUrl(options.httpUrl);
    options.stdioCommand ||= path.join(
      options.activatedPath || '',
      'packages/mcp-compat/bin/commander-stdio.mjs'
    );
    options.releaseIdentity = await activatedReleaseIdentity(options.activatedPath, options.releaseSha);
    options.launcherIdentity = await launcherIdentity(options.activatedPath, options.stdioCommand);
    const failures = validate(options);
    if (failures.length) throw new Error(failures.join(','));
    const childEnv = Object.fromEntries(
      ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'TMPDIR', 'COMMANDER_MCP_TOKEN']
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]])
    );
    childEnv.COMMANDER_MCP_URL = options.httpUrl;
    stdio = new StdioMcpClient(options.stdioCommand, [], {
      cwd: options.workspace,
      env: childEnv,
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
    await stdio?.close();
  }
}
