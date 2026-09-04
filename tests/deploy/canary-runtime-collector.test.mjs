import assert from 'node:assert/strict';
import test from 'node:test';
import { collectRuntimeEvidence, HttpMcpClient, StdioMcpClient } from '../../scripts/canary-runtime-collector.mjs';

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
};

class FakeClient {
  constructor({ deny = true, failRun = false } = {}) {
    this.deny = deny;
    this.failRun = failRun;
    this.calls = [];
  }
  async initialize() {
    this.calls.push('initialize');
    return { serverInfo: { name: 'commander' } };
  }
  async reconnect() {
    this.calls.push('reconnect');
    return this.initialize();
  }
  async call(method, params = {}) {
    this.calls.push(`${method}:${params.name || ''}`);
    if (method === 'tools/list') return { tools: [{ name: 'machine.run' }] };
    const args = params.arguments || {};
    if (args.action === 'claim')
      return {
        structuredContent: {
          workspace: { fingerprint: 'f'.repeat(64) },
          lease: { lease_id: 'lease' },
        },
      };
    if (args.action === 'snapshot') return { structuredContent: { snapshot_id: 'snap_1' } };
    if (args.action === 'patch')
      return { structuredContent: { workspace: { fingerprint: 'e'.repeat(64) } } };
    if (args.action === 'read' && args.root !== options.workspace) {
      if (this.deny) throw new Error('POLICY_DENIED');
      return { structuredContent: {} };
    }
    if (params.name === 'machine.run') {
      if (this.failRun) throw new Error('runner failed token=secret');
      return { structuredContent: { stdout: 'canary-ok' } };
    }
    if (params.name === 'machine.task') {
      assert.ok(['cursor', 'codex', 'cline'].includes(args.agent_type));
      return { structuredContent: { status: 'done' } };
    }
    if (args.action === 'read') return { structuredContent: { content: 'needle\n' } };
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
  assert.equal(artifact.release.runtime_config_fingerprint.length, 64);
  assert.equal(artifact.release.policy_capability_fingerprint.length, 64);
  assert.equal(artifact.vendor_service_mutated, false);
  assert.equal(stdio.calls.filter((call) => call === 'initialize').length, 1);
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
  client.close();
});


test('HTTP client aborts a stalled loopback request with a bounded error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_url, { signal }) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
  try {
    const client = new HttpMcpClient(options.httpUrl, { timeoutMs: 1 });
    await assert.rejects(client.initialize(), /http_probe_timeout/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
