import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';
import {
  collectRuntimeEvidence,
  HttpMcpClient,
  StdioMcpClient,
  activatedReleaseIdentity,
  launcherIdentity,
} from '../../scripts/canary-runtime-collector.mjs';

const options = {
  releaseSha: 'a'.repeat(40),
  artifactDigest: 'b'.repeat(64),
  rollbackSha: 'c'.repeat(40),
  rollbackDigest: 'd'.repeat(64),
  nativeDigest: 'e'.repeat(64),
  activatedPath: '/opt/commander/releases/a',
  deviceId: 'dev-canary',
  runtimeConfig: 'safe-config',
  policyCapabilities: 'bounded-policy',
  workspace: '/work/canary',
  probeFile: 'probe.txt',
  probeNeedle: 'needle',
  httpUrl: 'http://127.0.0.1:18791/mcp',
  releaseIdentity: { source_sha: 'a'.repeat(40), schema_version: 2 },
  launcherIdentity: {
    path: '/opt/commander/releases/a/packages/mcp-compat/bin/commander-stdio.mjs',
    sha256: 'f'.repeat(64),
    version: '0.2.0',
  },
};

class FakeClient {
  constructor({ deny = true, failRun = false, taskOutput = 'canary-task-ok' } = {}) {
    this.deny = deny;
    this.failRun = failRun;
    this.calls = [];
    this.taskOutput = taskOutput;
    this.taskRequests = [];
    this.workspaceRequests = [];
    this.content = 'needle\n';
  }
  async initialize() {
    this.calls.push('initialize');
    return { serverInfo: { name: 'commander' } };
  }
  async reconnect() {
    this.calls.push('reconnect');
    return this.initialize();
  }
  async call(method, params = {}, callOptions) {
    this.calls.push(`${method}:${params.name || ''}`);
    if (method === 'tools/list')
      return {
        tools: ['machine.workspace', 'machine.run', 'machine.task'].map((name) => ({ name })),
      };
    const args = params.arguments || {};
    if (params.name === 'machine.workspace') this.workspaceRequests.push(args);
    if (args.action === 'claim')
      return {
        structuredContent: {
          workspace: { fingerprint: 'f'.repeat(64) },
          lease: { lease_id: `lease_${'a'.repeat(32)}` },
        },
      };
    if (args.action === 'snapshot')
      return { structuredContent: { snapshot_id: `snap_${'b'.repeat(32)}` } };
    if (args.action === 'patch') {
      this.content = args.new_string;
      return {
        structuredContent: {
          workspace: { fingerprint: 'e'.repeat(64) },
          mutation: { applied: true },
        },
      };
    }
    if (args.action === 'revert') {
      this.content = 'needle\n';
      return { structuredContent: { mutation: { applied: true } } };
    }
    if (args.action === 'search')
      return { structuredContent: { matches: [{ path: options.probeFile, text: 'needle' }] } };
    if (args.action === 'read' && args.root !== options.workspace) {
      if (this.deny) throw new Error('POLICY_DENIED');
      return { structuredContent: {} };
    }
    if (params.name === 'machine.run') {
      if (this.failRun) throw new Error('runner failed token=secret');
      return { structuredContent: { stdout: 'canary-ok', status: 'exited', exit_code: 0 } };
    }
    if (params.name === 'machine.task') {
      assert.ok(['cursor', 'codex', 'cline'].includes(args.agent_type));
      this.taskRequests.push({ args, callOptions });
      return { structuredContent: { status: 'done', result: { stdout: this.taskOutput } } };
    }
    if (args.action === 'read')
      return { structuredContent: { content: this.content, truncated: false } };
    return { structuredContent: {} };
  }
}

test('collector generates a pass only from completed executable probes', async () => {
  const http = new FakeClient();
  const stdio = new FakeClient();
  const artifact = await collectRuntimeEvidence(options, { http, stdio });
  assert.equal(artifact.result, 'pass');
  assert.deepEqual(artifact.fail_reasons, []);
  assert.ok(artifact.contract_actions.every((action) => action.result === 'pass'));
  assert.equal(artifact.release.test_manifest_version, 'canary-runtime/v3');
  assert.deepEqual(Object.keys(artifact.client_results), artifact.client_paths);
  for (const actions of Object.values(artifact.client_results)) {
    assert.deepEqual(
      actions.map(({ id }) => id),
      artifact.contract_actions.map(({ id }) => id)
    );
    assert.ok(actions.every((action) => action.result === 'pass'));
  }
  assert.equal(artifact.release.runtime_config_fingerprint.length, 64);
  assert.equal(artifact.release.policy_capability_fingerprint.length, 64);
  assert.equal(artifact.vendor_service_mutated, false);
  assert.equal(stdio.calls.filter((call) => call === 'initialize').length, 2);
  for (const client of [http, stdio]) {
    assert.ok(client.calls.includes('tools/call:machine.run'));
    assert.ok(client.calls.includes('tools/call:machine.task'));
    assert.equal(client.taskRequests[0].args.timeout_ms, 60_000);
    assert.equal(client.taskRequests[0].callOptions.timeoutMs, 65_000);
    const claim = client.workspaceRequests.find((args) => args.action === 'claim');
    const release = client.workspaceRequests.find((args) => args.action === 'release');
    assert.equal(claim.ttl_ms, 180_000);
    assert.equal(release.owner_id, claim.owner_id);
    assert.equal(release.lease_id, `lease_${'a'.repeat(32)}`);
  }
  assert.equal(artifact.collector.task_timeout_ms, 60_000);
  assert.deepEqual(artifact.collector.stdio_launcher, options.launcherIdentity);
});

test('bounded task timeout reaches both task policy and both transport deadlines', async () => {
  const http = new FakeClient();
  const stdio = new FakeClient();
  const artifact = await collectRuntimeEvidence(
    { ...options, taskTimeoutMs: 120_000 },
    { http, stdio }
  );
  assert.equal(artifact.result, 'pass');
  for (const client of [http, stdio]) {
    assert.equal(client.taskRequests[0].args.timeout_ms, 120_000);
    assert.equal(client.taskRequests[0].callOptions.timeoutMs, 125_000);
  }
  assert.equal(artifact.collector.task_timeout_ms, 120_000);
});

test('invalid deadlines fail before any probe and cannot silently use the default', async () => {
  for (const taskTimeoutMs of [0, -1, 999, 300_001, Infinity, NaN, 1.5, '60000']) {
    const http = new FakeClient();
    const artifact = await collectRuntimeEvidence(
      { ...options, taskTimeoutMs },
      { http, stdio: new FakeClient() }
    );
    assert.ok(artifact.fail_reasons.includes('invalid_task_timeout_ms'));
    assert.deepEqual(http.calls, []);
  }
});

test('a successful exit with wrong task output cannot pass', async () => {
  const artifact = await collectRuntimeEvidence(options, {
    http: new FakeClient(),
    stdio: new FakeClient({ taskOutput: 'not the sentinel' }),
  });
  assert.equal(artifact.result, 'fail');
  assert.ok(artifact.fail_reasons.includes('machine.task:unexpected_task_result'));
});

test('stdio behavioral failure cannot be masked by a passing HTTP path', async () => {
  const artifact = await collectRuntimeEvidence(options, {
    http: new FakeClient(),
    stdio: new FakeClient({ failRun: true }),
  });
  assert.equal(artifact.result, 'fail');
  assert.equal(artifact.contract_actions.find((a) => a.id === 'machine.run').result, 'fail');
});

test('HTTP passes never mask skipped stdio actions after an early failure', async () => {
  const http = new FakeClient();
  const stdio = new FakeClient();
  const call = stdio.call.bind(stdio);
  stdio.call = async (method, params, callOptions) => {
    if (params?.arguments?.action === 'claim') throw new Error('stdio_claim_failed');
    return call(method, params, callOptions);
  };
  const artifact = await collectRuntimeEvidence(options, { http, stdio });
  assert.equal(artifact.result, 'fail');
  assert.equal(artifact.contract_actions.find((a) => a.id === 'search').result, 'skipped');
  assert.ok(artifact.client_results['chatgpt:loopback-http'].every((a) => a.result === 'pass'));
  const stdioActions = artifact.client_results['local-agent:stdio'];
  assert.equal(stdioActions.find((a) => a.id === 'files.read_write').result, 'fail');
  for (const id of [
    'search',
    'machine.run',
    'machine.task',
    'restart_reconnect',
    'security_matrix',
  ]) {
    assert.equal(stdioActions.find((a) => a.id === id).result, 'skipped');
    assert.equal(artifact.contract_actions.find((a) => a.id === id).result, 'skipped');
  }
  assert.equal(artifact.contract_actions.find((a) => a.id === 'files.read_write').result, 'fail');
  assert.ok(!stdio.calls.includes('tools/call:machine.run'));
  assert.ok(artifact.fail_reasons.includes('incomplete_behavioral_evidence'));
});

test('runtime v3 schema requires both named client result sets without breaking older artifacts', async () => {
  const schema = JSON.parse(await fs.readFile('docs/canary-parity.schema.json', 'utf8'));
  const runtimeRule = schema.allOf.find(
    (rule) =>
      rule.if?.properties?.release?.properties?.test_manifest_version?.const === 'canary-runtime/v3'
  );
  assert.deepEqual(runtimeRule.then.required, ['client_results']);
  assert.ok(!schema.required.includes('client_results'));
  assert.equal(schema.properties.client_results.additionalProperties, false);
  assert.deepEqual(schema.properties.client_results.required, [
    'chatgpt:loopback-http',
    'local-agent:stdio',
  ]);
  for (const contract of Object.values(schema.properties.client_results.properties)) {
    assert.equal(contract.$ref, '#/properties/contract_actions');
  }
});

test('failed stdio initialization does not erase successful HTTP initialization', async () => {
  const http = new FakeClient();
  const stdio = new FakeClient();
  stdio.initialize = async () => {
    throw new Error('stdio_initialize_failed');
  };
  const artifact = await collectRuntimeEvidence(options, { http, stdio });
  assert.equal(artifact.result, 'fail');
  assert.equal(artifact.client_results['chatgpt:loopback-http'][0].result, 'pass');
  assert.equal(artifact.client_results['local-agent:stdio'][0].result, 'fail');
  assert.equal(artifact.contract_actions[0].result, 'fail');
  assert.ok(artifact.contract_actions.slice(1).every((a) => a.result === 'skipped'));
  assert.deepEqual(http.workspaceRequests, []);
});

test('missing launcher provenance fails before probing', async () => {
  const http = new FakeClient();
  const artifact = await collectRuntimeEvidence(
    { ...options, launcherIdentity: undefined },
    { http, stdio: new FakeClient() }
  );
  assert.ok(artifact.fail_reasons.includes('missing_launcher_identity'));
  assert.deepEqual(http.calls, []);
});

test('activated release identity rejects a claimed SHA that disagrees with the installed manifest', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-release-identity-'));
  const manifestSha = '1'.repeat(40);
  try {
    await fs.writeFile(
      path.join(root, 'release-manifest.json'),
      JSON.stringify({
        schema_version: 2,
        product: 'chefgroep-commander',
        version: '0.2.0',
        git_sha: manifestSha,
        artifact_format: 'runtime-native-tar-gzip-v2',
      })
    );
    assert.deepEqual(await activatedReleaseIdentity(root, manifestSha), {
      source_sha: manifestSha,
      schema_version: 2,
    });
    await assert.rejects(
      activatedReleaseIdentity(root, '2'.repeat(40)),
      /activated_release_sha_mismatch/
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('collector cannot pass with release identity that disagrees with the claimed source SHA', async () => {
  const http = new FakeClient();
  const artifact = await collectRuntimeEvidence(
    { ...options, releaseIdentity: { source_sha: '2'.repeat(40), schema_version: 2 } },
    { http, stdio: new FakeClient() }
  );
  assert.equal(artifact.result, 'fail');
  assert.ok(artifact.fail_reasons.includes('missing_or_invalid_activated_release_identity'));
  assert.deepEqual(http.calls, []);
});

test('launcher identity binds executable bytes and package version to the activation root', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-launcher-identity-'));
  const pkg = path.join(root, 'packages/mcp-compat');
  const command = path.join(pkg, 'bin/commander-stdio.mjs');
  try {
    await fs.mkdir(path.dirname(command), { recursive: true });
    await fs.writeFile(command, '#!/usr/bin/env node\n', { mode: 0o755 });
    await fs.writeFile(
      path.join(pkg, 'package.json'),
      JSON.stringify({ name: '@chefgroep/mcp-compat', version: '0.2.0' })
    );
    const identity = await launcherIdentity(root, command);
    assert.equal(identity.path, command);
    assert.match(identity.sha256, /^[a-f0-9]{64}$/);
    assert.equal(identity.version, '0.2.0');
    await assert.rejects(
      launcherIdentity(root, process.execPath),
      /launcher_not_from_activated_release/
    );
    await fs.chmod(command, 0o644);
    await assert.rejects(launcherIdentity(root, command), /launcher_not_executable/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('collector fails closed when either client path is absent', async () => {
  const artifact = await collectRuntimeEvidence(options, { http: new FakeClient() });
  assert.equal(artifact.result, 'fail');
  assert.ok(artifact.fail_reasons.includes('both_client_paths_required'));
  assert.ok(artifact.contract_actions.every((action) => action.result === 'skipped'));
});

test('collector records probe failure, redacts secrets, and cannot pass skipped work', async () => {
  const artifact = await collectRuntimeEvidence(options, {
    http: new FakeClient({ failRun: true }),
    stdio: new FakeClient(),
  });
  assert.equal(artifact.result, 'fail');
  assert.equal(
    artifact.contract_actions.find((action) => action.id === 'machine.run').result,
    'fail'
  );
  assert.doesNotMatch(JSON.stringify(artifact), /token=secret/);
  assert.ok(artifact.fail_reasons.includes('incomplete_behavioral_evidence'));
});

test('later probe failure still restores the owned probe and releases its lease', async () => {
  const http = new FakeClient({ failRun: true });
  await collectRuntimeEvidence(options, { http, stdio: new FakeClient() });
  assert.ok(http.workspaceRequests.some((args) => args.action === 'revert'));
  assert.equal(http.workspaceRequests.at(-1).action, 'release');
});

test('collector fails when the security matrix does not observe policy denial', async () => {
  const artifact = await collectRuntimeEvidence(options, {
    http: new FakeClient({ deny: false }),
    stdio: new FakeClient(),
  });
  assert.equal(artifact.result, 'fail');
  assert.equal(
    artifact.contract_actions.find((action) => action.id === 'security_matrix').result,
    'fail'
  );
});

test('collector validates every release and runtime identity before probing', async () => {
  const artifact = await collectRuntimeEvidence(
    { ...options, nativeDigest: null },
    { http: new FakeClient(), stdio: new FakeClient() }
  );
  assert.equal(artifact.result, 'fail');
  assert.ok(artifact.fail_reasons.includes('missing_or_invalid_native_digest'));
  assert.ok(artifact.contract_actions.every((action) => action.result === 'skipped'));
});

test('collector rejects an unsupported task agent before it can issue probes', async () => {
  const artifact = await collectRuntimeEvidence(
    { ...options, taskAgent: 'command' },
    { http: new FakeClient(), stdio: new FakeClient() }
  );
  assert.equal(artifact.result, 'fail');
  assert.ok(artifact.fail_reasons.includes('invalid_task_agent'));
  assert.ok(artifact.contract_actions.every((action) => action.result === 'skipped'));
});

test('stdio client converts a launch failure into a bounded probe error', async () => {
  const client = new StdioMcpClient('/definitely/not/a/commander-launcher');
  await assert.rejects(client.initialize(), /stdio_spawn_failed/);
  await client.close();
});

test('HTTP client aborts a stalled loopback request with a bounded error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_url, { signal }) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
        once: true,
      });
    });
  try {
    const client = new HttpMcpClient(options.httpUrl, { timeoutMs: 1 });
    await assert.rejects(client.initialize(), /http_probe_timeout/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('failed tool results, no-op mutations, wrong catalogs and misleading sentinels cannot pass', async () => {
  const cases = [
    ['catalog', 'required_tools_missing'],
    ['patch-noop', 'probe_patch_not_applied'],
    ['missing-lease', 'invalid_claim_lease'],
    ['missing-fingerprint', 'invalid_claim_fingerprint'],
    ['missing-snapshot', 'invalid_snapshot_id'],
    ['missing-restore-fingerprint', 'probe_restore_failed:missing_restore_metadata'],
    ['patch-readback', 'probe_patch_readback_mismatch'],
    ['search-error', 'mcp_tool_error'],
    ['search-empty', 'probe_search_match_missing'],
    ['run-error', 'mcp_tool_error'],
    ['run-failed', 'unexpected_run_result'],
    ['revert-error', 'mcp_tool_error'],
    ['revert-noop', 'probe_revert_not_applied'],
    ['revert-readback', 'probe_restore_readback_mismatch'],
  ];
  for (const [fault, expected] of cases) {
    class FaultyClient extends FakeClient {
      async call(method, params = {}, callOptions) {
        const result = await super.call(method, params, callOptions);
        const action = params.arguments?.action;
        if (fault === 'missing-lease' && action === 'claim')
          delete result.structuredContent.lease.lease_id;
        if (fault === 'missing-fingerprint' && action === 'claim')
          delete result.structuredContent.workspace.fingerprint;
        if (fault === 'missing-snapshot' && action === 'snapshot')
          delete result.structuredContent.snapshot_id;
        if (fault === 'missing-restore-fingerprint' && action === 'patch')
          delete result.structuredContent.workspace.fingerprint;
        if (fault === 'catalog' && method === 'tools/list') return { tools: [{ name: 'wrong' }] };
        if (fault === 'patch-noop' && action === 'patch')
          result.structuredContent.mutation.applied = false;
        if (
          fault === 'patch-readback' &&
          action === 'read' &&
          this.content.includes('commander-canary-probe')
        )
          result.structuredContent.content = 'no change';
        if (fault === 'search-error' && action === 'search') result.isError = true;
        if (fault === 'search-empty' && action === 'search') result.structuredContent.matches = [];
        if (fault === 'run-error' && params.name === 'machine.run') result.isError = true;
        if (fault === 'run-failed' && params.name === 'machine.run') {
          result.structuredContent.status = 'failed';
          result.structuredContent.exit_code = 17;
        }
        if (fault === 'revert-error' && action === 'revert') result.isError = true;
        if (fault === 'revert-noop' && action === 'revert')
          result.structuredContent.mutation.applied = false;
        if (
          fault === 'revert-readback' &&
          action === 'read' &&
          this.workspaceRequests.some((a) => a.action === 'revert')
        )
          result.structuredContent.content = 'not restored';
        return result;
      }
    }
    const faulty = new FaultyClient();
    const artifact = await collectRuntimeEvidence(options, {
      http: new FakeClient(),
      stdio: faulty,
    });
    assert.equal(artifact.result, 'fail', fault);
    assert.ok(
      artifact.fail_reasons.some((reason) => reason.includes(expected)),
      `${fault}: ${artifact.fail_reasons}`
    );
    if (['missing-lease', 'missing-fingerprint', 'missing-snapshot'].includes(fault)) {
      assert.ok(!faulty.workspaceRequests.some((args) => args.action === 'patch'));
      assert.equal(faulty.content, 'needle\n');
    }
  }
});

test('stdio evidence retains a finite error category rather than opaque RPC secrets', async () => {
  const token = 'fixtureOpaqueCredential_0123456789';
  const client = new StdioMcpClient(process.execPath, [
    '-e',
    `
    process.stdin.on('data', d => {
      const m = JSON.parse(d);
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'${token}',data:{code:'${token}'}}})+'\\n');
    });
  `,
  ]);
  try {
    await assert.rejects(client.initialize(), (error) => {
      assert.equal(error.message, 'stdio_rpc_error');
      assert.ok(!JSON.stringify(error).includes(token));
      return true;
    });
  } finally {
    await client.close();
  }
});

test(
  'real gateway and exact stdio executable round-trip the workspace on both paths (task-only fixture)',
  // Dual real gateway + stdio client regularly needs >15s on shared CI runners
  // (observed ~24s). Keep the assertion budget; widen only the wall clock.
  { timeout: 60000 },
  async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-collector-roundtrip-'));
    const workspace = path.join(parent, 'workspace');
    await fs.mkdir(workspace);
    const git = (...args) => {
      const result = spawnSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    git('init', '-q');
    await fs.writeFile(path.join(workspace, 'probe.txt'), 'needle\n');
    git('add', 'probe.txt');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'fixture'
    );
    const gateway = createGateway({
      deviceId: options.deviceId,
      cwd: workspace,
      allowedDirectories: [workspace],
      workspaceSnapshotDir: path.join(parent, 'snapshots'),
      taskPolicy: Policy.trusted({ allowedDirectories: [workspace] }),
    });
    const { url } = await gateway.listen();
    const activatedPath = path.resolve('.');
    const command = path.join(activatedPath, 'packages/mcp-compat/bin/commander-stdio.mjs');
    const direct = new HttpMcpClient(url, { token: '' });
    const local = new StdioMcpClient(command, [], {
      cwd: workspace,
      env: { PATH: process.env.PATH, COMMANDER_MCP_URL: url },
    });
    const counts = [0, 0];
    const fixtures = [direct, local].map((client, index) => ({
      initialize: () => client.initialize(),
      reconnect: () => client.reconnect(),
      call: (method, params, callOptions) => {
        // No nested agent is launched in unit tests. All filesystem, process,
        // policy, lease, protocol and reconnect operations use the real gateway.
        if (method === 'tools/call' && params.name === 'machine.task') {
          counts[index]++;
          return Promise.resolve({
            structuredContent: { status: 'done', result: { stdout: 'canary-task-ok' } },
          });
        }
        return client.call(method, params, callOptions);
      },
    }));
    try {
      const artifact = await collectRuntimeEvidence(
        {
          ...options,
          workspace,
          httpUrl: url,
          activatedPath,
          launcherIdentity: await launcherIdentity(activatedPath, command),
        },
        { http: fixtures[0], stdio: fixtures[1] }
      );
      assert.equal(artifact.result, 'pass', JSON.stringify(artifact.fail_reasons));
      assert.deepEqual(counts, [1, 1]);
      assert.equal(await fs.readFile(path.join(workspace, 'probe.txt'), 'utf8'), 'needle\n');
      assert.equal(
        spawnSync('git', ['-C', workspace, 'status', '--porcelain'], { encoding: 'utf8' }).stdout,
        ''
      );
    } finally {
      direct.close();
      await local.close();
      gateway.server.closeAllConnections();
      await gateway.close();
      await fs.rm(parent, { recursive: true, force: true });
    }
  }
);
