import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  packagePlugin,
  PLUGIN_SKILLS,
  readSkillFiles,
} from '../../scripts/package-chatgpt-plugin.mjs';

test('plugin packaging emits only first-party remote wiring and preserves existing output', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const result = packagePlugin({ mcpUrl: 'https://commander.example/mcp', output });
  assert.equal(result.submitted, false);
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  assert.equal(manifest.name, 'chefgroep-commander');
  const compatibility = JSON.parse(fs.readFileSync(path.join(output, '.codex-plugin/plugin.json')));
  assert.equal(compatibility.apps, undefined);
  assert.equal(compatibility.onboardingSkill, undefined);
  assert.equal(compatibility.author.name, 'ChefGroep');
  assert.deepEqual(compatibility.interface.capabilities, ['Read', 'Write']);
  assert.deepEqual(manifest.extensions['com.openai'].interface, compatibility.interface);
  assert.equal(compatibility.skills, './skills/');
  assert.equal(compatibility.mcpServers, './mcp.json');
  assert.deepEqual(fs.readdirSync(path.join(output, 'skills')).sort(), [...PLUGIN_SKILLS].sort());
  for (const name of PLUGIN_SKILLS) {
    const skill = path.join(output, 'skills', name, 'SKILL.md');
    assert.match(fs.readFileSync(skill, 'utf8'), new RegExp(`^---\\nname: ${name}\\n`));
    for (const relative of [
      'references/verification.md',
      'agents/openai.yaml',
      ...(name === 'commander-connect' ? ['references/capabilities.md'] : []),
    ]) {
      const source = new URL(`../../packages/plugin/skills/${name}/${relative}`, import.meta.url);
      assert.deepEqual(
        fs.readFileSync(path.join(output, 'skills', name, relative)),
        fs.readFileSync(source),
        `support file preserved byte-for-byte: ${name}/${relative}`
      );
    }
  }
  assert.equal(result.skills.length, PLUGIN_SKILLS.length);
  assert.deepEqual(mcp.mcpServers, {
    commander: { type: 'streamable-http', url: 'https://commander.example/mcp' },
  });
  const original = fs.readFileSync(path.join(output, 'mcp.json'), 'utf8');
  assert.throws(() => packagePlugin({ mcpUrl: 'https://different.example/mcp', output }), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(output, 'mcp.json'), 'utf8'), original);
});

test('skill packaging retains nested binary assets and rejects linked files or directories', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-skill-files-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const source = path.join(parent, 'skill');
  fs.mkdirSync(path.join(source, 'assets', 'nested'), { recursive: true });
  const bytes = Buffer.from([0, 255, 128, 10]);
  fs.writeFileSync(path.join(source, 'assets', 'nested', 'sample.bin'), bytes);
  assert.deepEqual(readSkillFiles(source), [
    { name: path.join('assets', 'nested', 'sample.bin'), content: bytes },
  ]);

  const outside = path.join(parent, 'private');
  fs.writeFileSync(outside, 'must not enter the package');
  const link = path.join(source, 'linked');
  fs.symlinkSync(outside, link);
  assert.throws(() => readSkillFiles(source), /must be a regular file/);
  fs.unlinkSync(link);
  fs.symlinkSync(parent, link, 'dir');
  assert.throws(() => readSkillFiles(source), /must be a regular file/);
  assert.throws(() => readSkillFiles(link), /must be a real directory/);
});

test('registered OpenAI mapping is explicit and optional, never a fabricated connection', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-app-mapping-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  assert.throws(
    () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId: '../token' }),
    /app ID/
  );
  assert.equal(fs.existsSync(output), false);
  const appId = 'plugin_asdk_app_fixture123';
  const sourceSha = 'a'.repeat(40);
  assert.throws(
    () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, sourceSha: 'main' }),
    /source SHA/
  );
  assert.equal(fs.existsSync(output), false);
  packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId, sourceSha });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, '.app.json'))), {
    apps: { commander: { id: 'asdk_app_fixture123', required: true } },
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  assert.equal(manifest.extensions['com.openai'].apps, './.app.json');
  const client = JSON.parse(fs.readFileSync(path.join(output, '.codex-plugin/plugin.json')));
  assert.equal(client.apps, manifest.extensions['com.openai'].apps);
  assert.equal(client.onboardingSkill, './skills/commander-connect/SKILL.md');
  assert.match(fs.readFileSync(path.join(output, client.onboardingSkill), 'utf8'), /machine\.devices/);
  const release = JSON.parse(fs.readFileSync(path.join(output, 'release-manifest.json')));
  assert.equal(release.git_sha, sourceSha);
  assert.equal(release.version, manifest.version);
  assert.deepEqual(release.skills, [...PLUGIN_SKILLS]);
});

test('plugin packaging rejects secret-bearing or non-HTTPS destinations before writing', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-invalid-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  for (const mcpUrl of [
    'http://localhost/mcp',
    'https://user:secret@example.com/mcp',
    'https://example.com/mcp?token=secret',
    'https://example.com/mcp#token',
    'https://example.com/other',
  ]) {
    assert.throws(() => packagePlugin({ mcpUrl, output }), /MCP URL/);
    assert.equal(fs.existsSync(output), false);
  }
});

test('generated package ships the commander-connect skill and a faithful README', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-connect-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const mcpUrl = 'https://commander.example/mcp';
  const appId = 'plugin_asdk_app_fixture123';
  const result = packagePlugin({ mcpUrl, output, appId, sourceSha: 'b'.repeat(40) });

  for (const legacy of [
    'commander-workspace',
    'commander-files',
    'commander-execution',
    'commander-jobs',
    'commander-tasks',
    'commander-targets',
    'commander-desktop',
    'commander-release',
    'commander-webmcp',
  ]) {
    assert.ok(PLUGIN_SKILLS.includes(legacy), `legacy skill preserved: ${legacy}`);
  }
  assert.ok(PLUGIN_SKILLS.includes('commander-connect'), 'connection skill added to catalog');
  assert.equal(result.skills.length, PLUGIN_SKILLS.length);
  const connect = fs.readFileSync(
    path.join(output, 'skills', 'commander-connect', 'SKILL.md'),
    'utf8'
  );
  assert.match(connect, /^---\nname: commander-connect\n/);
  assert.match(connect, /^description: .+/m);
  assert.match(connect, /machine\.devices/, 'published skill discovers the central fleet');
  assert.match(
    connect,
    /single central gateway/,
    'published skill does not bind ChatGPT to one host'
  );
  assert.ok(connect.split('\n').length < 80, 'connection skill stays under 80 lines');

  const readme = fs.readFileSync(path.join(output, 'README.md'), 'utf8');
  // Exact line equality, not a substring check: the endpoint must be the whole
  // MCP URL on its own line, never embedded inside a different URL.
  const endpointLine = readme.split('\n').find((line) => line.startsWith('- MCP URL:'));
  assert.ok(endpointLine, 'README states the validated endpoint');
  assert.equal(endpointLine, `- MCP URL: ${mcpUrl} (as written in \`mcp.json\`)`);
  assert.ok(readme.includes(result.version), 'README states the package version');
  assert.ok(
    readme.includes('asdk_app_fixture123'),
    'README mentions the canonical registered app mapping'
  );
  assert.ok(
    !readme.includes('plugin_asdk_app_fixture123'),
    'README never advertises the noncanonical ID'
  );
  assert.ok(readme.includes(`${PLUGIN_SKILLS.length} curated first-party skills`));
  assert.match(readme, /generated/i);
  assert.match(readme, /not submitted/i);
  assert.match(readme, /not deployed/);
  assert.match(readme, /not an HTTP server to host/);
  assert.match(readme, /static bearer must be delivered by the trusted ingress/);
  assert.doesNotMatch(readme, /Host this package behind/);
  assert.doesNotMatch(readme, /bearer\s*[:=]\s*\S+/i);
  assert.doesNotMatch(readme, /authorization\s*:\s*\S+/i);
  assert.doesNotMatch(readme, /token\s*[:=]\s*\S+/i);
  const referenced = [...readme.matchAll(/`([A-Za-z0-9./_-]+)`/g)]
    .map((match) => match[1])
    .filter((ref) => ref.endsWith('.json') || ref.endsWith('.md') || ref.endsWith('/'));
  assert.ok(referenced.length >= 4, 'README references its packaged files');
  for (const ref of referenced) {
    assert.ok(fs.existsSync(path.join(output, ref)), `README references existing file: ${ref}`);
  }
});

test('registered app mapping uses valid canonical asdk_app_ id', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-normalized-app-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  packagePlugin({
    mcpUrl: 'https://commander.example/mcp',
    output,
    appId: 'plugin_asdk_app_fixture123',
  });
  const mapping = JSON.parse(fs.readFileSync(path.join(output, '.app.json')));
  assert.equal(mapping.apps.commander.id, 'asdk_app_fixture123');
});

test('canonical registered server IDs remain valid without plugin prefix', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-app-ids-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const appId of [
    'asdk_app_fixture123',
    'connector_fixture123',
    'templated_apps_fixture123',
    'plugin_connector_fixture123',
  ]) {
    const output = path.join(parent, appId);
    packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId });
    const got = JSON.parse(fs.readFileSync(path.join(output, '.app.json'))).apps.commander.id;
    assert.equal(got, appId.replace(/^plugin_/, ''));
  }
  for (const appId of [
    'plugin_fake_fixture',
    'plugin_asdk_app_',
    'asdk_app_',
    'plugin_asdk_app_!broken',
  ]) {
    const output = path.join(parent, `invalid-${appId.replace(/[^a-zA-Z0-9-]/g, '-')}`);
    assert.throws(
      () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, appId }),
      /app ID/
    );
    assert.equal(fs.existsSync(output), false);
  }
});

test('plugin packaging supports explicit resource-local CIMD OAuth', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-oauth-plugin-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'oauth');
  assert.throws(
    () => packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, oauth: 'none' }),
    /OAuth mode/
  );
  assert.equal(fs.existsSync(output), false, 'invalid OAuth mode must not write a package');
  packagePlugin({ mcpUrl: 'https://commander.example/mcp', output, oauth: 'cimd' });
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  // The declared mcp.schema.json streamable-http entry is closed: only
  // type/url/headers are permitted. CIMD auth lives on the plugin manifest's
  // com.openai extension so conforming clients can still parse the wiring.
  assert.deepEqual(mcp.mcpServers, {
    commander: { type: 'streamable-http', url: 'https://commander.example/mcp' },
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  assert.deepEqual(manifest.extensions['com.openai'].auth, {
    type: 'oauth',
    client: { mode: 'cimd' },
    baseScopes: ['commander:read'],
    defaultScopes: ['commander:read', 'commander:execute'],
  });
  const compatibility = JSON.parse(fs.readFileSync(path.join(output, '.codex-plugin/plugin.json')));
  assert.deepEqual(compatibility.auth, manifest.extensions['com.openai'].auth);
  assert.equal(fs.existsSync(path.join(output, '.app.json')), false);
  const readme = fs.readFileSync(path.join(output, 'README.md'), 'utf8');
  assert.match(readme, /OAuth: CIMD/);
  assert.doesNotMatch(readme, /Bearer [^\s]+/);
});

test('packager CLI honors opt-in CIMD without changing the default packaging mode', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cimd-cli-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'cli');
  const run = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('../../scripts/package-chatgpt-plugin.mjs', import.meta.url)),
      '--mcp-url',
      'https://commander.example/mcp',
      '--out',
      output,
      '--oauth-cimd',
    ],
    { encoding: 'utf8' }
  );
  assert.equal(run.status, 0, run.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  assert.equal(manifest.extensions['com.openai'].auth.client.mode, 'cimd');
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  assert.deepEqual(Object.keys(mcp.mcpServers.commander).sort(), ['type', 'url']);
});

test('CIMD OAuth and canonical app ID work together without broadening scopes', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-combined-app-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  packagePlugin({
    mcpUrl: 'https://commander.example/mcp',
    output,
    appId: 'plugin_asdk_app_fixture123',
    oauth: 'cimd',
  });
  const registration = JSON.parse(fs.readFileSync(path.join(output, '.app.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  assert.equal(registration.apps.commander.id, 'asdk_app_fixture123');
  assert.deepEqual(manifest.extensions['com.openai'].auth, {
    type: 'oauth',
    client: { mode: 'cimd' },
    baseScopes: ['commander:read'],
    defaultScopes: ['commander:read', 'commander:execute'],
  });
  assert.deepEqual(Object.keys(mcp.mcpServers.commander).sort(), ['type', 'url']);
});

function dcrMetadata() {
  const issuer = 'https://auth.example';
  return {
    protectedResource: {
      resource: 'https://commander.example/mcp',
      authorization_servers: [issuer],
      scopes_supported: ['commander:read', 'commander:execute'],
    },
    authorizationServer: {
      issuer,
      authorization_endpoint: issuer + '/authorize',
      token_endpoint: issuer + '/oauth/token',
      registration_endpoint: issuer + '/oauth/register',
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
      client_id_metadata_document_supported: false,
      scopes_supported: ['profile:read', 'commander:read', 'commander:execute'],
    },
  };
}

test('explicit direct DCR mode emits the documented server-level OAuth extension', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-dcr-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const metadata = dcrMetadata();
  metadata.authorizationServer.unrelated = 'not-for-package';
  packagePlugin({
    mcpUrl: metadata.protectedResource.resource,
    output,
    oauth: 'dcr',
    oauthMetadata: metadata,
  });
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  const server = mcp.mcpServers.commander;
  assert.deepEqual(server.extensions['com.openai'].auth, {
    type: 'oauth',
    authorizationServerBase: 'https://auth.example',
    authorizationUrl: 'https://auth.example/authorize',
    tokenUrl: 'https://auth.example/oauth/token',
    registrationUrl: 'https://auth.example/oauth/register',
    resource: 'https://commander.example/mcp',
    client: { mode: 'dcr' },
    defaultScopes: ['commander:read'],
  });
  assert.equal(server.url, metadata.protectedResource.resource);
  assert.equal(server.type, 'streamable-http');
  assert.ok(!JSON.stringify(mcp).includes('not-for-package'));
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'plugin.json')));
  assert.equal(manifest.extensions['com.openai'].auth, undefined);
  const compat = JSON.parse(fs.readFileSync(path.join(output, '.codex-plugin/plugin.json')));
  assert.equal(compat.auth, undefined);
  assert.equal(fs.existsSync(path.join(output, '.app.json')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, 'mcp_config.json'))), {
    mcpServers: { commander: { serverUrl: metadata.protectedResource.resource } },
  });
  const readme = fs.readFileSync(path.join(output, 'README.md'), 'utf8');
  assert.match(readme, /DCR with commander:read as the only default scope/);
  assert.match(readme, /does not register a client or grant OAuth access/);
});

test('DCR metadata fails closed before creating any package', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-dcr-invalid-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const mcpUrl = 'https://commander.example/mcp';
  const invalid = [
    [
      (m) => {
        m.protectedResource.resource += '/';
      },
      /exact MCP resource/,
    ],
    [
      (m) => {
        m.protectedResource.authorization_servers = ['https://other.example'];
      },
      /issuer must match/,
    ],
    [
      (m) => {
        m.protectedResource.authorization_servers.push('https://other.example');
      },
      /issuer must match/,
    ],
    [
      (m) => {
        m.protectedResource.scopes_supported = ['commander:execute'];
      },
      /advertise commander:read/,
    ],
    [
      (m) => {
        m.authorizationServer.scopes_supported = ['profile:read', 'mcp:read'];
      },
      /issuer must advertise commander:read/,
    ],
    [
      (m) => {
        delete m.authorizationServer.scopes_supported;
      },
      /issuer must advertise commander:read/,
    ],
    [
      (m) => {
        m.authorizationServer.scopes_supported = [];
      },
      /issuer must advertise commander:read/,
    ],
    [
      (m) => {
        m.authorizationServer.code_challenge_methods_supported = ['plain'];
      },
      /S256/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint_auth_methods_supported = ['client_secret_basic'];
      },
      /public-client/,
    ],
    [
      (m) => {
        m.authorizationServer.grant_types_supported = ['client_credentials'];
      },
      /authorization code/,
    ],
    [
      (m) => {
        delete m.authorizationServer.registration_endpoint;
      },
      /registration_endpoint/,
    ],
    [
      (m) => {
        m.authorizationServer.registration_endpoint = 'https://other.example/register';
      },
      /issuer origin/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint = 'https://auth.example/oauth/token?opaque=fixture';
      },
      /without credentials/,
    ],
    [
      (m) => {
        m.authorizationServer.authorization_endpoint =
          'https://user:fixture@auth.example/authorize';
      },
      /without credentials/,
    ],
    [
      (m) => {
        m.authorizationServer.authorization_endpoint = 'http://auth.example/authorize';
      },
      /HTTPS URL/,
    ],
    [
      (m) => {
        m.authorizationServer.issuer = 'https://auth.example' + String.fromCharCode(10);
      },
      /HTTPS URL/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint += '?';
      },
      /without credentials/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint += '#';
      },
      /without credentials/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint = 'https://auth.example/a/../token';
      },
      /canonical HTTPS URL/,
    ],
    [
      (m) => {
        m.authorizationServer.token_endpoint =
          'https:' + String.fromCharCode(92, 92) + 'auth.example/token';
      },
      /HTTPS URL/,
    ],
  ];
  for (const [mutate, expected] of invalid) {
    const metadata = dcrMetadata();
    mutate(metadata);
    assert.throws(
      () => packagePlugin({ mcpUrl, output, oauth: 'dcr', oauthMetadata: metadata }),
      expected
    );
    assert.equal(fs.existsSync(output), false);
  }
  assert.throws(() => packagePlugin({ mcpUrl, output, oauth: 'dcr' }), /exact MCP resource/);
  assert.throws(
    () => packagePlugin({ mcpUrl, output, oauthMetadata: dcrMetadata() }),
    /only accepted/
  );
  assert.throws(
    () =>
      packagePlugin({
        mcpUrl,
        output,
        oauth: 'dcr',
        oauthMetadata: dcrMetadata(),
        appId: 'asdk_app_fixture123',
      }),
    /must not also declare/
  );
  assert.equal(fs.existsSync(output), false);
});

test('packager CLI accepts explicit DCR metadata without changing other modes', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-dcr-cli-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  const script = fileURLToPath(
    new URL('../../scripts/package-chatgpt-plugin.mjs', import.meta.url)
  );
  const args = [
    script,
    '--mcp-url',
    'https://commander.example/mcp',
    '--out',
    output,
    '--oauth-dcr',
  ];
  const env = { ...process.env };
  delete env.COMMANDER_OPENAI_APP_ID;
  const missing = spawnSync(process.execPath, args, { encoding: 'utf8', env });
  assert.notEqual(missing.status, 0);
  assert.equal(fs.existsSync(output), false);
  const metadata = JSON.stringify(dcrMetadata());
  const cli = (input) =>
    spawnSync(process.execPath, [...args, '--oauth-metadata-stdin'], {
      input,
      encoding: 'utf8',
      env,
    });
  for (const input of ['not-json-never-log-this', metadata.padEnd(65537, ' ')]) {
    const rejected = cli(input);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /public JSON metadata/);
    assert.doesNotMatch(rejected.stderr, /not-json-never-log-this/);
    assert.equal(fs.existsSync(output), false);
  }
  const run = cli(metadata.padEnd(65536, ' '));
  assert.equal(run.status, 0, run.stderr);
  const mcp = JSON.parse(fs.readFileSync(path.join(output, 'mcp.json')));
  assert.equal(mcp.mcpServers.commander.extensions['com.openai'].auth.client.mode, 'dcr');
});

test('rejects development gateway before writing a package', () => {
  for (const host of ['commander-dev.chefgroep.online', 'COMMANDER-DEV.chefgroep.online.']) {
    assert.throws(
      () => packagePlugin({ mcpUrl: `https://${host}/mcp` }),
      /development gateway/
    );
  }
});
