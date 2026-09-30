import assert from 'node:assert/strict';
import test from 'node:test';
import { IngressConfigError, loadIngressConfig } from '../../packages/ingress/src/registry.mjs';
import { createAdapterStatus } from '../../packages/ingress/src/status.mjs';
import { validateOpenAiTunnelAdapter } from '../../packages/ingress-openai-tunnel/src/config.mjs';

test('ingress registry rejects a global OpenAI switch', () => {
  assert.throws(
    () => loadIngressConfig({ openai: true, adapters: [] }),
    (err) => err instanceof IngressConfigError && err.code === 'GLOBAL_VENDOR_SWITCH',
  );
});

test('disabled unknown types are skipped; enabled unknown types fail closed', () => {
  const skipped = loadIngressConfig({
    adapters: [{ id: 'future', type: 'not-a-real-adapter', enabled: false }],
  });
  assert.equal(skipped.adapters[0].enabled, false);
  assert.throws(
    () => loadIngressConfig({ adapters: [{ id: 'future', type: 'not-a-real-adapter', enabled: true }] }),
    /unknown ingress adapter type/,
  );
});

test('openai adapter validator is injected and duplicate ids fail', () => {
  const loaded = loadIngressConfig(
    {
      adapters: [
        {
          id: 'chatgpt-secure-mcp',
          type: 'openai-secure-mcp-tunnel',
          mcp_url: 'http://127.0.0.1:18791/mcp',
          binary_path: '/tmp/tunnel-client-runtime',
          binary_sha256: 'a'.repeat(64),
          health_listen_addr: '127.0.0.1:18792',
          secrets: { tunnel_id_file: '/tmp/tid', api_key_file: '/tmp/key' },
        },
      ],
    },
    { validators: { 'openai-secure-mcp-tunnel': validateOpenAiTunnelAdapter } },
  );
  assert.equal(loaded.byId.get('chatgpt-secure-mcp').mcp_url, 'http://127.0.0.1:18791/mcp');
  assert.equal(loaded.byId.get('chatgpt-secure-mcp').flavor, 'tunnel-client-runtime');
  assert.throws(
    () =>
      loadIngressConfig({
        adapters: [
          { id: 'dup', type: 'stdio', enabled: false },
          { id: 'dup', type: 'streamable-http', enabled: false },
        ],
      }),
    /duplicate adapter id/,
  );
});

test('status snapshot is provider-neutral', () => {
  const status = createAdapterStatus({
    adapter_id: 'chatgpt-secure-mcp',
    type: 'openai-secure-mcp-tunnel',
    state: 'running',
    healthy: true,
    ready: true,
    connections: 1,
    reconnect_count: 2,
    last_error_class: null,
    started_at: '2026-08-27T00:00:00.000Z',
    version: '0.0.14',
  });
  assert.equal(status.adapter_id, 'chatgpt-secure-mcp');
  assert.equal(status.type, 'openai-secure-mcp-tunnel');
  assert.equal(Object.hasOwn(status, 'openaiTunnelThingWhatever'), false);
  assert.equal(Object.hasOwn(status, 'openai'), false);
});
