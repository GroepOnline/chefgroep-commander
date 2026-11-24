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
  'commander-connect',
]);

export function readSkillFiles(directory) {
  const files = [];
  const visit = (current, relative = '') => {
    if (!fs.lstatSync(current).isDirectory()) {
      throw new Error(`Skill directory must be a real directory: ${current}`);
    }
    for (const entry of fs.readdirSync(current).sort()) {
      const source = path.join(current, entry);
      const name = path.join(relative, entry);
      const stat = fs.lstatSync(source);
      if (stat.isDirectory()) {
        visit(source, name);
      } else {
        if (!stat.isFile()) throw new Error(`Skill entry must be a regular file: ${name}`);
        const fd = fs.openSync(
          source,
          fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
        );
        try {
          if (!fs.fstatSync(fd).isFile()) {
            throw new Error(`Skill entry must be a regular file: ${name}`);
          }
          files.push({ name, content: fs.readFileSync(fd) });
        } finally {
          fs.closeSync(fd);
        }
      }
    }
  };
  visit(directory);
  return files;
}

export function packagePlugin({ mcpUrl, output, appId, sourceSha, oauth } = {}) {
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
  // The URL in ChatGPT uses plugin_asdk_app_..., but the .app.json schema
  // requires the canonical asdk_app_... identifier without plugin_.
  const registeredAppId =
    typeof appId === 'string' && appId.startsWith('plugin_')
      ? appId.slice('plugin_'.length)
      : appId;
  if (oauth !== undefined && oauth !== 'cimd') {
    throw new Error('OAuth mode must be cimd when explicitly set');
  }
  if (
    registeredAppId !== undefined &&
    (typeof registeredAppId !== 'string' ||
      !/^(?:asdk_app|connector|templated_apps)_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(registeredAppId))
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
    const source = fileURLToPath(new URL(`../packages/plugin/skills/${name}/`, import.meta.url));
    // Read the complete skill before creating output: references, agent metadata
    // and assets are part of the skill contract, not optional packaging debris.
    const files = readSkillFiles(source);
    const text = files.find((file) => file.name === 'SKILL.md')?.content.toString('utf8');
    if (!text?.startsWith(`---\nname: ${name}\n`) || !/^description: .+/m.test(text)) {
      throw new Error(`Skill metadata missing: ${name}`);
    }
    return { name, files };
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
  // CIMD OAuth is an OpenAI-vendor extension; it belongs on the plugin
  // manifest's com.openai surface. The mcp.schema.json streamable-http server
  // entry is closed (type/url/headers only), so putting it there would make
  // conforming clients reject the whole wiring file.
  const openai = {
    interface: interfaceMetadata,
    ...(registeredAppId ? { apps: './.app.json' } : {}),
    ...(oauth === 'cimd'
      ? {
          auth: {
            type: 'oauth',
            client: { mode: 'cimd' },
            baseScopes: ['commander:read'],
            defaultScopes: ['commander:read', 'commander:execute'],
          },
        }
      : {}),
  };
  write('plugin.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    ...identity,
    author: { name: 'ChefGroep' },
    repository: 'https://github.com/GroepOnline/chefgroep-commander',
    extensions: { 'com.openai': openai },
  });
  if (registeredAppId) write('.app.json', { apps: { commander: { id: registeredAppId } } });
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
  for (const { name, files } of skills) {
    for (const file of files) {
      const destination = path.join(root, 'skills', name, file.name);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.writeFileSync(destination, file.content, { flag: 'wx', mode: 0o600 });
    }
  }
  // Closed schema: streamable-http entries allow only type, url and headers.
  const server = { type: 'streamable-http', url: url.href };
  write('mcp.json', {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { commander: server },
  });
  // Antigravity (AGY) & Gemini plugin MCP config (no credentials or static tokens).
  write('mcp_config.json', {
    mcpServers: {
      commander: {
        serverUrl: url.href,
      },
    },
  });
  fs.mkdirSync(path.join(root, '.codex-plugin'), { mode: 0o700 });
  write('.codex-plugin/plugin.json', {
    ...identity,
    author: { name: 'ChefGroep' },
    skills: './skills/',
    mcpServers: './mcp.json',
    ...openai,
  });
  // README is generated from a fixed safe template and only ever states the validated
  // endpoint, package version and optional registered app mapping; never credentials.
  const readme = [
    '# ChefGroep Commander plugin package (generated)',
    '',
    `Generated packaging artifact for ${identity.name} version ${version}.`,
    'It is not submitted to OpenAI, not deployed, and not an installed or accepted integration.',
    'It contains no credentials, tokens or cookies.',
    '',
    '## Packaged files',
    '',
    '- `plugin.json` — portable plugin manifest',
    '- `mcp.json` — Streamable HTTP MCP wiring (ChatGPT, Claude, Cursor, Codex)',
    '- `mcp_config.json` — Antigravity (AGY) / Gemini plugin MCP wiring',
    '- `.codex-plugin/plugin.json` — Codex compatibility manifest',
    ...(registeredAppId
      ? [`- \`.app.json\` — registered OpenAI app mapping (app ID ${registeredAppId})`]
      : []),
    ...(sourceSha ? ['- `release-manifest.json` — source SHA provenance (not a release)'] : []),
    `- \`skills/\` — ${PLUGIN_SKILLS.length} curated first-party skills`,
    '',
    '## Endpoint',
    '',
    `- MCP URL: ${url.href} (as written in \`mcp.json\`)`,
    `- Package version: ${version} (follows the source package; generating is not a release)`,
    ...(oauth === 'cimd' ? ['- OAuth: CIMD with commander:read and commander:execute scopes'] : []),
    '',
    '## Install and connect (private Developer Mode)',
    '',
    '1. Verify the approved HTTPS ingress routes the MCP URL above to the Commander gateway.',
    '   This package is client wiring and skills, not an HTTP server to host.',
    '2. In ChatGPT Developer Mode, add an MCP connection using the same URL and complete OAuth',
    '   where configured. A static bearer must be delivered by the trusted ingress, never pasted',
    '   into this package; do not select noauth to bypass a protected deployment.',
    '3. Select the Commander plugin in a conversation and discover its advertised tools and',
    '   schemas before any call.',
    '',
    '## Connect acceptance (record outcomes honestly)',
    '',
    '1. Inspect an explicitly named device and workspace; compare with a direct Commander result.',
    '2. Request a path outside capability scope; confirm denial and that no file changed.',
    '3. Where policy allows, make one bounded change; confirm approval and lease/fingerprint enforcement.',
    '4. Record connection, source SHA, time and outcomes; never record credentials or raw secrets.',
    '',
    'Public submission, cloud deployment and live ChatGPT acceptance are separate gates that',
    'this generated package does not satisfy.',
  ];
  fs.writeFileSync(path.join(root, 'README.md'), `${readme.join('\n')}\n`, {
    flag: 'wx',
    mode: 0o600,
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
    if (
      (args.length !== 4 && args.length !== 5) ||
      args[0] !== '--mcp-url' ||
      args[2] !== '--out' ||
      (args.length === 5 && args[4] !== '--oauth-cimd')
    ) {
      throw new Error(
        'Usage: package-chatgpt-plugin.mjs --mcp-url https://HOST/mcp --out NEW_DIRECTORY [--oauth-cimd]'
      );
    }
    console.log(
      JSON.stringify(
        packagePlugin({
          mcpUrl: args[1],
          output: args[3],
          appId: process.env.COMMANDER_OPENAI_APP_ID,
          sourceSha: process.env.COMMANDER_RELEASE_SOURCE_SHA,
          oauth: args[4] === '--oauth-cimd' ? 'cimd' : undefined,
        })
      )
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
