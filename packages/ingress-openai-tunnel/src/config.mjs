import { IngressConfigError } from '../../ingress/src/errors.mjs';
import { normalizeFlavor } from './lock.mjs';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export function isLoopbackHost(host) {
  if (!host) return false;
  const normalized = String(host).replace(/^\[(.*)\]$/, '$1').toLowerCase();
  return LOOPBACK.has(normalized);
}

export function assertLoopbackBind(host, label) {
  if (host === '0.0.0.0' || host === '::' || host === '*' || host === '') {
    throw new IngressConfigError(`${label} must not bind a public interface`, 'PUBLIC_BIND_FORBIDDEN');
  }
  if (!isLoopbackHost(host)) {
    throw new IngressConfigError(`${label} must be loopback`, 'PUBLIC_BIND_FORBIDDEN');
  }
}

export function parseListenAddr(raw, label = 'health.listen_addr') {
  const value = String(raw || '').trim();
  if (!value) throw new IngressConfigError(`${label} is required`, 'INVALID_LISTEN');
  const v6 = value.match(/^\[([^\]]+)\]:(\d+)$/);
  const v4 = value.match(/^([^:]+):(\d+)$/);
  const match = v6 || v4;
  if (!match) throw new IngressConfigError(`${label} must be host:port`, 'INVALID_LISTEN');
  const host = match[1];
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new IngressConfigError(`${label} port is invalid`, 'INVALID_LISTEN');
  }
  assertLoopbackBind(host, label);
  return { host, port, addr: `${host === '::1' ? '[::1]' : host}:${port}` };
}

export function parseMcpUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    throw new IngressConfigError('mcp_url is invalid', 'INVALID_MCP_URL');
  }
  if (url.username || url.password) {
    throw new IngressConfigError('mcp_url must not contain credentials', 'INVALID_MCP_URL');
  }
  if (url.search || url.hash) {
    throw new IngressConfigError('mcp_url must not contain query or fragment', 'INVALID_MCP_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new IngressConfigError('mcp_url must be http(s)', 'INVALID_MCP_URL');
  }
  assertLoopbackBind(url.hostname, 'mcp_url');
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new IngressConfigError('mcp_url HTTP is loopback-only', 'INVALID_MCP_URL');
  }
  if (!url.pathname.endsWith('/mcp')) {
    throw new IngressConfigError('mcp_url must target the gateway /mcp path', 'INVALID_MCP_URL');
  }
  return url.toString().replace(/\/$/, '');
}

const SUPERVISION = Object.freeze(['auto', 'foreground', 'managed-runtime']);

export function validateOpenAiTunnelAdapter(raw) {
  if (raw.mcp_command || raw.command || raw.stdio) {
    throw new IngressConfigError(
      'adapter must wrap Streamable HTTP MCP, not spawn a second catalog',
      'PARALLEL_MCP_FORBIDDEN',
    );
  }
  const mcpUrl = parseMcpUrl(raw.mcp_url);
  const health = parseListenAddr(raw.health_listen_addr || '127.0.0.1:18792');
  if (health.port === 0) {
    throw new IngressConfigError('health.listen_addr port 0 is not valid (bind an explicit port)', 'INVALID_LISTEN');
  }
  const supervision = raw.supervision || 'auto';
  if (!SUPERVISION.includes(supervision)) {
    throw new IngressConfigError(`unknown supervision: ${supervision}`, 'INVALID_SUPERVISION');
  }
  const secrets = raw.secrets && typeof raw.secrets === 'object' ? raw.secrets : {};
  if (!secrets.tunnel_id_file || !secrets.api_key_file) {
    throw new IngressConfigError('tunnel_id_file and api_key_file are required', 'SECRET_MISSING');
  }
  if (!raw.binary_path) {
    throw new IngressConfigError('binary_path is required', 'BINARY_MISSING');
  }
  if (!raw.binary_sha256 || !/^[0-9a-f]{64}$/.test(raw.binary_sha256)) {
    throw new IngressConfigError('binary_sha256 is required', 'CHECKSUM_REQUIRED');
  }
  const backoff = {
    initial_ms: Number(raw.backoff?.initial_ms) > 0 ? Number(raw.backoff.initial_ms) : 200,
    max_ms: Number(raw.backoff?.max_ms) > 0 ? Number(raw.backoff.max_ms) : 5_000,
    multiplier: Number(raw.backoff?.multiplier) > 1 ? Number(raw.backoff.multiplier) : 2,
  };
  // Normalize before alias validation so a bad flavor still fails as
  // FLAVOR_REJECTED even when the adapter id is absent.
  const flavor = normalizeFlavor(raw.flavor);
  // The alias is placed verbatim into tunnel-client argv
  // (`runtimes connect <alias>` / `runtimes stop <alias>`). It must be a slug
  // that can never be read as a flag — no leading dash, no whitespace, no
  // path or option characters.
  const validatedAlias = typeof raw.alias === 'string' && raw.alias ? raw.alias : raw.id;
  if (typeof validatedAlias !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(validatedAlias)) {
    throw new IngressConfigError(
      'alias must be a lowercase slug ([a-z0-9_-], no leading dash)',
      'INVALID_ALIAS',
    );
  }
  return {
    mcp_url: mcpUrl,
    binary_path: String(raw.binary_path),
    binary_sha256: String(raw.binary_sha256),
    flavor,
    health_listen_addr: health.addr,
    health_host: health.host,
    health_port: health.port,
    supervision,
    alias: validatedAlias,
    secrets: {
      tunnel_id_file: String(secrets.tunnel_id_file),
      api_key_file: String(secrets.api_key_file),
      gateway_bearer_file: secrets.gateway_bearer_file ? String(secrets.gateway_bearer_file) : null,
    },
    status_file: raw.status_file ? String(raw.status_file) : null,
    lock_path: raw.lock_path ? String(raw.lock_path) : null,
    backoff,
  };
}
