#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function packagePlugin({ mcpUrl, output }) {
  const url = new URL(mcpUrl);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/mcp')
  ) {
    throw new Error(
      'MCP URL must be HTTPS, end in /mcp, and contain no credentials, query or fragment'
    );
  }
  if (typeof output !== 'string' || !output.trim()) throw new Error('Output directory is required');
  const root = path.resolve(output);
  // A new directory is the transaction boundary: never overwrite an existing package.
  fs.mkdirSync(root, { recursive: false, mode: 0o700 });
  const version = JSON.parse(
    fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  ).version;
  const identity = {
    name: 'chefgroep-commander',
    version,
    description: 'Inspect workspaces and execute governed tasks on explicit Commander devices.',
  };
  const write = (name, value) =>
    fs.writeFileSync(path.join(root, name), `${JSON.stringify(value, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  write('plugin.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    ...identity,
    author: { name: 'ChefGroep' },
    repository: 'https://github.com/GroepOnline/chefgroep-commander',
  });
  write('mcp.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { commander: { type: 'streamable-http', url: url.href } },
  });
  fs.mkdirSync(path.join(root, '.codex-plugin'), { mode: 0o700 });
  write('.codex-plugin/plugin.json', {
    ...identity,
    author: { name: 'ChefGroep' },
    interface: {
      displayName: 'ChefGroep Commander',
      shortDescription: 'Inspect workspaces and run governed tasks.',
      longDescription: identity.description,
      developerName: 'ChefGroep',
      category: 'Developer Tools',
      capabilities: ['Read', 'Write'],
      defaultPrompt: ['Inspect the git workspace on my explicitly selected Commander device.'],
    },
  });
  return { directory: root, mcp_url: url.href, version, submitted: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--mcp-url' || args[2] !== '--out') {
      throw new Error(
        'Usage: package-chatgpt-plugin.mjs --mcp-url https://HOST/mcp --out NEW_DIRECTORY'
      );
    }
    console.log(JSON.stringify(packagePlugin({ mcpUrl: args[1], output: args[3] })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
