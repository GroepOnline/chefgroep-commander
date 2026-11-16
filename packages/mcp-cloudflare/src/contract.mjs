/**
 * Static facts about the first-party loopback gateway.
 * This module does not read the environment, open sockets, or execute commands.
 */

export const SERVER_NAME = 'chefgroep-commander-mcp-cloudflare';
export const SERVER_VERSION = '0.3.10';
export const SURFACE_ROLE = 'authless-remote-tools';

export const GATEWAY_CONTRACT = Object.freeze({
  schema: 'commander-gateway-contract/v1',
  host: '127.0.0.1',
  port: 18791,
  bind: 'loopback',
  loopback_only: true,
  public_bind: false,
  health_path: '/healthz',
  mcp_path: '/mcp',
  launch: 'bash scripts/cloud-agent-gateway.sh',
  secrets_included: false,
  proxies_execution: false,
  replaces_gateway: false,
  device_daemon_exposed: false,
});

export function surfaceHealth() {
  return {
    status: 'ok',
    name: SERVER_NAME,
    version: SERVER_VERSION,
    role: SURFACE_ROLE,
    proxies_execution: false,
    secrets_included: false,
    replaces_commander_gateway: false,
  };
}

export function surfaceIdentity(protocol = {}) {
  return {
    name: SERVER_NAME,
    version: SERVER_VERSION,
    role: SURFACE_ROLE,
    mcp_route: '/mcp',
    latest_protocol_version: protocol.latest ?? null,
    supported_protocol_versions: Array.isArray(protocol.supported) ? [...protocol.supported] : [],
    replaces_commander_gateway: false,
    public_device_daemon: false,
    secrets_included: false,
  };
}
