export const TRUSTED_WEB_CLIENT_ORIGINS = Object.freeze([
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://claude.ai',
]);

export function normalizePeer(address) {
  const value = String(address || '').trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  return mapped ? mapped[1] : value;
}

function isLoopbackIpv4(host) {
  if (typeof host !== 'string') return false;
  const octets = host.split('.');
  if (octets.length !== 4 || octets[0] !== '127') return false;
  return octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

function isCanonicalLoopbackHost(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

export function isLoopback(host) {
  if (typeof host !== 'string') return false;
  const normalized = normalizePeer(host);
  return normalized === '::1' || normalized === 'localhost' || isLoopbackIpv4(normalized);
}

const RESOURCE_HOST_RE =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:]+\])(?::([0-9]{1,5}))?$/;

function stripDefaultPort(host, protocol) {
  const suffix = protocol === 'https:' || protocol === 'https' ? ':443' : ':80';
  return host.endsWith(suffix) ? host.slice(0, -suffix.length) : host;
}

export function protectedResourceUrl(req, { allowLoopback = false, allowedHosts = null } = {}) {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  const match = RESOURCE_HOST_RE.exec(host);
  if (!match) return null;
  if (match[1] != null) {
    const port = Number(match[1]);
    if (port < 1 || port > 65535) return null;
  }
  let proto = req.socket?.encrypted ? 'https' : 'http';
  if (isLoopback(normalizePeer(req.socket?.remoteAddress))) {
    const forwarded = req.headers['x-forwarded-proto'];
    if (typeof forwarded === 'string') {
      const first = forwarded.split(',')[0].trim().toLowerCase();
      if (first === 'http' || first === 'https') proto = first;
    }
  }
  let url;
  try {
    url = new URL(`${proto}://${host}/mcp`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/mcp' || url.search || url.hash)
    return null;
  if (url.host.toLowerCase() !== stripDefaultPort(host, proto).toLowerCase()) return null;
  if (allowLoopback || allowedHosts !== null) {
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopbackOk = allowLoopback && isCanonicalLoopbackHost(hostname);
    const configuredOk =
      Array.isArray(allowedHosts) &&
      allowedHosts.some((candidate) => {
        if (typeof candidate !== 'string') return false;
        const normalized = candidate
          .trim()
          .replace(/^\[|\]$/g, '')
          .toLowerCase();
        return Boolean(normalized) && normalized === hostname;
      });
    if (!loopbackOk && !configuredOk) return null;
  }
  return url.href;
}

export function parseMcpHost(hostHeader, protocol = 'http:') {
  if (typeof hostHeader !== 'string' || !hostHeader) return null;
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  try {
    const url = new URL(`${protocol}//${hostHeader}/`);
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.host.toLowerCase() !== stripDefaultPort(hostHeader, protocol).toLowerCase()
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(raw) {
  if (raw == null) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  const out = [];
  for (const item of items) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) continue;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`Invalid allowed origin: ${trimmed}`);
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.origin !== trimmed
    ) {
      throw new Error(
        `Allowed origin must be a bare HTTPS origin without credentials, path, query or fragment: ${trimmed}`
      );
    }
    if (!out.includes(url.origin)) out.push(url.origin);
  }
  return out;
}

/**
 * Browser Origin is an extra CSRF/DNS-rebinding boundary, not a substitute for MCP
 * authentication. Non-browser clients can omit Origin. An anonymous loopback
 * gateway must also reject non-loopback Host authorities even without Origin.
 */
export function mcpBrowserOriginAllowed(
  origin,
  hostHeader,
  { anonymousLoopback = false, allowedOrigins = [] } = {}
) {
  const requestHost = parseMcpHost(hostHeader);
  if (
    anonymousLoopback &&
    (!requestHost || !isCanonicalLoopbackHost(requestHost.hostname.replace(/^\[|\]$/g, '')))
  )
    return false;
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  if (!requestHost) return false;
  if (TRUSTED_WEB_CLIENT_ORIGINS.includes(origin) || allowedOrigins.includes(origin)) return true;
  try {
    const browser = new URL(origin);
    const protocolRequestHost = parseMcpHost(hostHeader, browser.protocol);
    if (
      !protocolRequestHost ||
      browser.origin !== origin ||
      browser.host.toLowerCase() !== protocolRequestHost.host.toLowerCase()
    )
      return false;
    const local = isCanonicalLoopbackHost(browser.hostname.replace(/^\[|\]$/g, ''));
    return (
      (browser.protocol === 'http:' && local) ||
      (!anonymousLoopback && browser.protocol === 'https:')
    );
  } catch {
    return false;
  }
}
