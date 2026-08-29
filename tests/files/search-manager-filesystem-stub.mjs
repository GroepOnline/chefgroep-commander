import fs from 'node:fs/promises';

// search-manager.ts normally resolves this import through the mcp-compat
// TypeScript build. Runtime tests replace it with this minimal allowlist
// equivalent so the worker lifecycle can be exercised directly by Node.
export async function validatePath(candidate) {
  return fs.realpath(candidate);
}
