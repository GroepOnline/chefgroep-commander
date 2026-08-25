/**
 * blockedCommands is a UX hint only. It is not authorization (ADR-0003).
 * JobSupervisor and FileEngine must never consult this for allow/deny.
 */
export function uxCommandBlocked(command, blockedCommands = []) {
  if (!command || !Array.isArray(blockedCommands) || blockedCommands.length === 0) return false;
  const tokens = String(command)
    .split(/[\s;|&]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => t.split(/[\\/]/).pop().toLowerCase());
  const blocked = new Set(blockedCommands.map((c) => String(c).toLowerCase()));
  return tokens.some((t) => blocked.has(t));
}
