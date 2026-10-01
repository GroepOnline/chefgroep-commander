#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_SKILLS = Object.freeze([
  'commander-workspace',
  'commander-files',
  'commander-execution',
  'commander-jobs',
  'commander-tasks',
  'commander-targets',
  'commander-desktop',
  'commander-release',
  'commander-webmcp',
]);

export function packagePlugin({ mcpUrl, output, appId, sourceSha } = {}) {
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
  if (
    appId !== undefined &&
    (typeof appId !== 'string' || !/^plugin_asdk_app_[a-zA-Z0-9]+$/.test(appId))
  ) {
    throw new Error('OpenAI app ID must identify an existing registered MCP connection');
  }
  if (
    sourceSha !== undefined &&
    (typeof sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(sourceSha))
  ) {
    throw new Error('Plugin source SHA must be a full commit identity');
  }
  const skills = PLUGIN_SKILLS.map((name) => {
    const source = new URL(`../packages/plugin/skills/${name}/SKILL.md`, import.meta.url);
    const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let text;
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error(`Skill must be a regular file: ${name}`);
      text = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    if (!text.startsWith(`---\nname: ${name}\n`) || !/^description: .+/m.test(text)) {
      throw new Error(`Skill metadata missing: ${name}`);
    }
    return { name, text };
  });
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
  const interfaceMetadata = {
    displayName: 'ChefGroep Commander',
    shortDescription: 'Inspect workspaces and run governed tasks.',
    longDescription: identity.description,
    developerName: 'ChefGroep',
    category: 'Developer Tools',
    capabilities: ['Read', 'Write'],
    defaultPrompt: ['Inspect the git workspace on my explicitly selected Commander device.'],
  };
  const openai = { interface: interfaceMetadata, ...(appId ? { apps: './.app.json' } : {}) };
  write('plugin.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    ...identity,
    author: { name: 'ChefGroep' },
    repository: 'https://github.com/GroepOnline/chefgroep-commander',
    extensions: { 'com.openai': openai },
  });
  if (appId) write('.app.json', { apps: { commander: { id: appId } } });
  if (sourceSha)
    write('release-manifest.json', {
      schema_version: 1,
      product: identity.name,
      artifact_format: 'agent-plugin-v1',
      version,
      git_sha: sourceSha,
      mcp_url: url.href,
      skills: [...PLUGIN_SKILLS],
      submitted: false,
    });
  fs.mkdirSync(path.join(root, 'skills'), { mode: 0o700 });
  for (const { name, text } of skills) {
    fs.mkdirSync(path.join(root, 'skills', name), { mode: 0o700 });
    fs.writeFileSync(path.join(root, 'skills', name, 'SKILL.md'), text, {
      flag: 'wx',
      mode: 0o600,
    });
  }
  write('mcp.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { commander: { type: 'streamable-http', url: url.href } },
  });
  fs.mkdirSync(path.join(root, '.codex-plugin'), { mode: 0o700 });
  write('.codex-plugin/plugin.json', {
    ...identity,
    author: { name: 'ChefGroep' },
    skills: './skills/',
    mcpServers: './mcp.json',
    ...openai,
  });
  return {
    directory: root,
    mcp_url: url.href,
    version,
    skills: [...PLUGIN_SKILLS],
    submitted: false,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--mcp-url' || args[2] !== '--out') {
      throw new Error(
        'Usage: package-chatgpt-plugin.mjs --mcp-url https://HOST/mcp --out NEW_DIRECTORY'
      );
    }
    console.log(
      JSON.stringify(
        packagePlugin({
          mcpUrl: args[1],
          output: args[3],
          appId: process.env.COMMANDER_OPENAI_APP_ID,
          sourceSha: process.env.COMMANDER_RELEASE_SOURCE_SHA,
        })
      )
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
