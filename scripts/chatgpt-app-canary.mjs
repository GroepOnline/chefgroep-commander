#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpMcpClient } from '../packages/mcp-compat/src/loopback-client.mjs';
import {
  WORKSPACE_UI_URI,
  WORKSPACE_INSPECT_TOOL,
  workspaceView,
} from '../packages/gateway/src/app-surface.mjs';

export async function collectAppEvidence({ url, deviceId, root, token } = {}) {
  const client = new HttpMcpClient(url, { token });
  const evidence = {
    schema_version: 'commander-app-canary/v1',
    observed_at: new Date().toISOString(),
    client_path: 'loopback-http-protocol',
    chatgpt_attachment_verified: false,
    result: 'fail',
    checks: [],
  };
  let step = 'initialize';
  try {
    assert.ok(typeof deviceId === 'string' && deviceId && typeof root === 'string' && root);
    const init = await client.initialize();
    assert.ok(init.capabilities.resources);
    evidence.checks.push(step);
    step = 'tool_metadata';
    const { tools } = await client.call('tools/list');
    const tool = tools.find((item) => item.name === WORKSPACE_INSPECT_TOOL);
    assert.equal(tool?._meta?.ui?.resourceUri, WORKSPACE_UI_URI);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.ok(tool.outputSchema);
    evidence.checks.push(step);
    step = 'resource';
    const { resources } = await client.call('resources/list');
    assert.ok(resources.some((item) => item.uri === WORKSPACE_UI_URI));
    const { contents } = await client.call('resources/read', { uri: WORKSPACE_UI_URI });
    assert.equal(contents.length, 1);
    assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.deepEqual(contents[0]._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    assert.match(contents[0].text, /ui\/initialize/);
    evidence.resource_sha256 = crypto.createHash('sha256').update(contents[0].text).digest('hex');
    evidence.checks.push(step);
    step = 'workspace_inspect';
    const result = await client.call('tools/call', {
      name: WORKSPACE_INSPECT_TOOL,
      arguments: { device_id: deviceId, root },
    });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.device_id, deviceId);
    const view = workspaceView(result.structuredContent.workspace, deviceId);
    assert.ok(view);
    evidence.device_id = view.device_id;
    evidence.workspace_fingerprint = view.workspace.fingerprint;
    evidence.checks.push(step);
    evidence.result = 'pass';
  } catch {
    evidence.failed_check = step;
  } finally {
    client.close();
  }
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const argv = process.argv.slice(2);
    const values = {};
    for (let i = 0; i < argv.length; i += 2) {
      if (
        !['--url', '--device-id', '--root', '--out'].includes(argv[i]) ||
        argv[i + 1] == null ||
        Object.hasOwn(values, argv[i])
      )
        throw new Error('invalid arguments');
      values[argv[i]] = argv[i + 1];
    }
    if (!values['--url'] || !values['--device-id'] || !values['--root'])
      throw new Error('missing arguments');
    const evidence = await collectAppEvidence({
      url: values['--url'],
      deviceId: values['--device-id'],
      root: values['--root'],
      token: process.env.COMMANDER_MCP_TOKEN,
    });
    const text = `${JSON.stringify(evidence, null, 2)}\n`;
    if (values['--out']) fs.writeFileSync(values['--out'], text, { flag: 'wx', mode: 0o600 });
    else process.stdout.write(text);
    process.exitCode = evidence.result === 'pass' ? 0 : 1;
  } catch {
    console.error(
      'App canary failed. Supply --url LOOPBACK_URL --device-id ID --root PATH [--out NEW_FILE]; credentials belong only in COMMANDER_MCP_TOKEN.'
    );
    process.exitCode = 1;
  }
}
