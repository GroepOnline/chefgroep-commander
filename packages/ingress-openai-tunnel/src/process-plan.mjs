import { buildChildEnv } from '../../jobs/src/env.js';
import { assertNoAdminKey } from './secrets.mjs';

export function computeBackoff(attempt, { initial_ms = 200, max_ms = 5_000, multiplier = 2 } = {}) {
  const n = Math.max(0, Number(attempt) || 0);
  return Math.min(max_ms, initial_ms * multiplier ** n);
}

export function buildProcessPlan({ adapter, secrets, useManagedRuntime, binaryPath }) {
  const env = buildChildEnv({
    CONTROL_PLANE_TUNNEL_ID: secrets.tunnel_id,
    MCP_SERVER_URL: adapter.mcp_url,
    HEALTH_LISTEN_ADDR: adapter.health_listen_addr,
    LOG_FORMAT: 'json',
    LOG_LEVEL: 'info',
    MCP_STARTUP_WAIT_TIMEOUT: '60s',
  });
  delete env.OPENAI_ADMIN_KEY;
  delete env.OPENAI_ADMIN_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.CONTROL_PLANE_API_KEY;
  assertNoAdminKey(env);

  const argv = [binaryPath];
  if (useManagedRuntime) {
    argv.push('runtimes', 'connect', adapter.alias, '--json');
  } else {
    argv.push(
      'run',
      `--control-plane.api-key=file:${secrets.api_key_file}`,
      `--mcp.server-url=${adapter.mcp_url}`,
      `--health.listen-addr=${adapter.health_listen_addr}`,
      '--log.format=json',
      '--log.level=info',
    );
    if (secrets.gateway_bearer_file) {
      argv.push(`--mcp.extra-headers=Authorization: file:${secrets.gateway_bearer_file}`);
    }
  }

  if (useManagedRuntime) {
    env.CONTROL_PLANE_API_KEY = 'file:' + secrets.api_key_file;
    if (secrets.gateway_bearer) {
      env.MCP_EXTRA_HEADERS = `Authorization: file:${secrets.gateway_bearer_file}`;
    }
  }

  const joined = argv.join(' ');
  if (joined.includes(secrets.api_key) || (secrets.gateway_bearer && joined.includes(secrets.gateway_bearer))) {
    throw new Error('secret leaked into argv');
  }

  return {
    argv,
    env,
    cwd: process.cwd(),
    mcp_url: adapter.mcp_url,
    health_listen_addr: adapter.health_listen_addr,
    use_managed_runtime: Boolean(useManagedRuntime),
    principal: { id: `ingress:${adapter.id}`, kind: 'chatgpt' },
  };
}
