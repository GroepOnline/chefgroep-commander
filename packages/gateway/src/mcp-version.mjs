export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-06-18';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  DEFAULT_MCP_PROTOCOL_VERSION,
  '2025-03-26',
]);

export function isSupportedMcpProtocolVersion(value) {
  return SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(value);
}

export function negotiateMcpProtocolVersion(requestedVersion) {
  return isSupportedMcpProtocolVersion(requestedVersion)
    ? requestedVersion
    : DEFAULT_MCP_PROTOCOL_VERSION;
}
