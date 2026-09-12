#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../../../../packages/gateway/src/server.mjs';
import { HttpMcpClient } from '../../../../packages/mcp-compat/src/loopback-client.mjs';

const FEATURES = ['healthz', 'mcp-initialize', 'tools-list', 'machine-run', 'screenshot'];
const HELPER_NAME = 'verify-chefgroep-commander';
const ISOLATED_DEVICE = 'verify-isolated';
const ISOLATED_SESSION = 'verify-isolated-session';
const SHARED_SESSION = 'verify-shared-session';
const HEALTHZ_TIMEOUT_MS = 20_000;
const CLIENT_INFO = { name: 'verify-chefgroep-commander', version: '1' };

function printHelp() {
  process.stdout.write(`Usage: node drive-mcp.mjs [options]

Drive the ChefGroep Commander loopback gateway the way a client does.

Options:
  --feature <name>     ${FEATURES.join('|')} (required)
  --url <mcp-url>      default http://127.0.0.1:18791/mcp
  --isolated           ephemeral createGateway on 127.0.0.1:0
  --out <path>         write JSON evidence
  --allow-shared-mutation
                       allow machine.run against a non-isolated URL
  --help               this text

Bearer token is read from COMMANDER_MCP_TOKEN only. It is never printed.
`);
}

function parseArgs(argv) {
  const out = {
    feature: null,
    url: 'http://127.0.0.1:18791/mcp',
    isolated: false,
    out: null,
    allowSharedMutation: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    if (arg === '--isolated') {
      out.isolated = true;
      continue;
    }
    if (arg === '--allow-shared-mutation') {
      out.allowSharedMutation = true;
      continue;
    }
    if (arg === '--feature' || arg === '--url' || arg === '--out') {
      const value = argv[i + 1];
      if (value == null || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      i += 1;
      if (arg === '--feature') out.feature = value;
      else if (arg === '--url') out.url = value;
      else out.out = value;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function requireLoopbackMcpUrl(mcpUrl) {
  return new HttpMcpClient(mcpUrl).url.toString();
}

function healthUrlFromMcp(mcpUrl) {
  const url = new URL(requireLoopbackMcpUrl(mcpUrl));
  if (url.pathname.endsWith('/mcp')) {
    url.pathname = `${url.pathname.slice(0, -4)}/healthz`;
  } else {
    url.pathname = '/healthz';
  }
  return url.toString();
}

async function readHealth(healthUrl) {
  let response;
  try {
    response = await fetch(healthUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTHZ_TIMEOUT_MS),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error('healthz timed out');
    }
    throw error;
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`healthz returned non-JSON (${response.status})`);
  }
  return { status: response.status, json };
}

function assertHealthyNative(health) {
  if (health.status !== 200) throw new Error(`healthz HTTP ${health.status}`);
  if (health.json?.status !== 'healthy') {
    throw new Error(`healthz status ${health.json?.status ?? 'missing'}`);
  }
  const mode = health.json?.runtime?.execution_mode;
  if (mode !== 'native') {
    throw new Error(`execution_mode ${mode ?? 'missing'} (expected native)`);
  }
}

function assertNoBinaryLeak(healthJson, binaryPath) {
  if (!binaryPath) return;
  if (JSON.stringify(healthJson).includes(binaryPath)) {
    throw new Error('healthz leaked native binary path');
  }
}

async function withClient(mcpUrl, fn) {
  const client = new HttpMcpClient(mcpUrl, { timeoutMs: 20_000 });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

async function initializeVerifyClient(client) {
  return client.call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: CLIENT_INFO,
  });
}

export function classifyScreenshotSkip(error, display = '') {
  const rpcCode = error?.rpcError?.code;
  if (rpcCode === -32005) {
    return { feature: 'screenshot', skipped: true, reason: 'SCREEN_CAPTURE_DISABLED', rpcCode };
  }
  if (rpcCode === -32007) {
    return {
      feature: 'screenshot',
      skipped: true,
      reason: 'SCREEN_CAPTURE_AUTH_REQUIRED',
      rpcCode,
    };
  }
  if (rpcCode === -32006 && !display) {
    return { feature: 'screenshot', skipped: true, reason: 'no-display', rpcCode };
  }
  return null;
}

export function screenshotCaptureResult(body) {
  if (!body) throw new Error('screenshot missing structuredContent');
  if (!body.file_ref && !body.blob_ref) {
    throw new Error('screenshot missing file_ref/blob_ref');
  }
  return {
    feature: 'screenshot',
    skipped: false,
    device_id: body.device_id,
    backend: body.backend,
    image_included: body.image_included,
    image_omit_reason: body.image_omit_reason,
    has_file_ref: Boolean(body.file_ref),
    has_blob_ref: Boolean(body.blob_ref),
  };
}

async function cancelMachineJob(client, deviceId, sessionId, jobId) {
  try {
    await client.call('tools/call', {
      name: 'machine.job',
      arguments: {
        device_id: deviceId,
        session_id: sessionId,
        action: 'cancel',
        job_id: jobId,
      },
    });
  } catch {
    // Best-effort: the proof result must still surface, and isolated
    // persistDir teardown already drops the ledger.
  }
}

async function featureHealthz(mcpUrl, binaryPath) {
  const healthUrl = healthUrlFromMcp(mcpUrl);
  const health = await readHealth(healthUrl);
  assertHealthyNative(health);
  assertNoBinaryLeak(health.json, binaryPath);
  return {
    feature: 'healthz',
    healthUrl,
    httpStatus: health.status,
    status: health.json.status,
    execution_mode: health.json.runtime.execution_mode,
    auth_required: health.json.auth_required,
    device_id: health.json.device_id,
    service: health.json.service,
  };
}

async function featureInitialize(mcpUrl) {
  return withClient(mcpUrl, async (client) => {
    const result = await initializeVerifyClient(client);
    const name = result?.serverInfo?.name;
    if (name !== 'chefgroep-commander-gateway') {
      throw new Error(`serverInfo.name ${name ?? 'missing'}`);
    }
    if (!client.sessionId) throw new Error('missing mcp-session-id');
    return {
      feature: 'mcp-initialize',
      serverInfo: result.serverInfo,
      protocolVersion: result.protocolVersion,
      sessionIdPresent: true,
    };
  });
}

async function featureToolsList(mcpUrl) {
  return withClient(mcpUrl, async (client) => {
    await initializeVerifyClient(client);
    const listed = await client.call('tools/list', {});
    const names = (listed?.tools ?? []).map((tool) => tool.name);
    for (const required of ['machine.run', 'machine.job', 'machine.task', 'machine.screenshot']) {
      if (!names.includes(required)) {
        throw new Error(`tools/list missing ${required}`);
      }
    }
    return { feature: 'tools-list', tools: names };
  });
}

async function featureMachineRun(mcpUrl, deviceId, { sessionId, cancelAfter } = {}) {
  const sid = sessionId ?? ISOLATED_SESSION;
  return withClient(mcpUrl, async (client) => {
    await initializeVerifyClient(client);
    const result = await client.call('tools/call', {
      name: 'machine.run',
      arguments: {
        device_id: deviceId,
        session_id: sid,
        command: "printf '%s' verify-ok",
      },
    });
    const body = result?.structuredContent;
    try {
      if (body?.status !== 'exited') throw new Error(`run status ${body?.status ?? 'missing'}`);
      if (body?.exit_code !== 0) throw new Error(`exit_code ${body?.exit_code}`);
      if (body?.stdout !== 'verify-ok') throw new Error('stdout mismatch');
      if (body?.device_id !== deviceId) throw new Error('device_id mismatch');
      if (typeof body?.job_id !== 'string' || !/^job_[0-9a-f]{32}$/.test(body.job_id)) {
        throw new Error('job_id mismatch');
      }
      return {
        feature: 'machine-run',
        structuredContent: {
          status: body.status,
          exit_code: body.exit_code,
          stdout: body.stdout,
          device_id: body.device_id,
          session_id: body.session_id,
          job_id: body.job_id,
        },
      };
    } finally {
      if (cancelAfter && typeof body?.job_id === 'string') {
        await cancelMachineJob(client, deviceId, sid, body.job_id);
      }
    }
  });
}

async function featureScreenshot(mcpUrl, deviceId) {
  return withClient(mcpUrl, async (client) => {
    await initializeVerifyClient(client);
    try {
      const result = await client.call('tools/call', {
        name: 'machine.screenshot',
        arguments: { device_id: deviceId },
      });
      return screenshotCaptureResult(result?.structuredContent);
    } catch (error) {
      const skip = classifyScreenshotSkip(
        error,
        process.env.DISPLAY || process.env.WAYLAND_DISPLAY
      );
      if (skip) {
        const err = new Error('screenshot skipped');
        err.skip = skip;
        throw err;
      }
      throw error;
    }
  });
}

export async function runFeature(feature, mcpUrl, deviceId, binaryPath, options = {}) {
  switch (feature) {
    case 'healthz':
      return featureHealthz(mcpUrl, binaryPath);
    case 'mcp-initialize':
      return featureInitialize(mcpUrl);
    case 'tools-list':
      return featureToolsList(mcpUrl);
    case 'machine-run':
      return featureMachineRun(mcpUrl, deviceId, options);
    case 'screenshot':
      return featureScreenshot(mcpUrl, deviceId);
    default: {
      const exhaustive = feature;
      throw new Error(`unhandled feature: ${exhaustive}`);
    }
  }
}

export async function startIsolated(root, { create = createGateway } = {}) {
  const binary = path.join(root, 'target/release/commanderd');
  if (create === createGateway) {
    await fs.access(binary, fs.constants.X_OK);
  }
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-verify-'));
  let gateway = null;
  try {
    const persistDir = path.join(cwd, 'state');
    await fs.mkdir(persistDir, { recursive: true });
    gateway = create({
      deviceId: ISOLATED_DEVICE,
      cwd,
      host: '127.0.0.1',
      port: 0,
      persistDir,
      nativeCommanderdPath: binary,
      allowedDirectories: [cwd],
    });
    const listening = await gateway.listen();
    const started = { gateway, listening, cwd, binary };
    gateway = null;
    return started;
  } catch (error) {
    if (gateway) {
      try {
        await gateway.close();
      } catch {
        // Best-effort; the temp dir still has to go.
      }
    }
    try {
      await fs.rm(cwd, { recursive: true, force: true });
    } catch (rmError) {
      if (error && typeof error === 'object' && error.cause == null) {
        error.cause = rmError;
      }
    }
    throw error;
  }
}

export async function stopIsolated(isolated) {
  if (!isolated) return;
  if (isolated.gateway) {
    try {
      await isolated.gateway.close();
    } catch {
      // Best-effort; the temp dir still has to go.
    }
  }
  if (isolated.cwd) {
    await fs.rm(isolated.cwd, { recursive: true, force: true });
  }
}

function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
}

async function writeOut(outPath, payload) {
  if (!outPath) return;
  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.feature || !FEATURES.includes(args.feature)) {
    throw new Error(`--feature must be one of ${FEATURES.join(', ')}`);
  }
  if (args.feature === 'machine-run' && !args.isolated && !args.allowSharedMutation) {
    throw new Error('machine.run on a shared URL requires --isolated or --allow-shared-mutation');
  }

  const root = repoRoot();
  let isolated = null;
  let mcpUrl = args.url;
  let deviceId = null;
  let binaryPath = path.join(root, 'target/release/commanderd');
  try {
    if (args.isolated) {
      isolated = await startIsolated(root);
      mcpUrl = isolated.listening.url;
      deviceId = ISOLATED_DEVICE;
      binaryPath = isolated.binary;
    }
    mcpUrl = requireLoopbackMcpUrl(mcpUrl);
    if (!args.isolated) {
      const health = await readHealth(healthUrlFromMcp(mcpUrl));
      deviceId = health.json?.device_id;
      if (args.feature !== 'healthz' && !deviceId) {
        throw new Error('healthz missing device_id');
      }
    }

    const result = await runFeature(args.feature, mcpUrl, deviceId, binaryPath, {
      sessionId: args.isolated ? ISOLATED_SESSION : SHARED_SESSION,
      cancelAfter: args.feature === 'machine-run' && !args.isolated,
    });
    if (args.feature === 'machine-run' && args.isolated) {
      const after = await featureHealthz(mcpUrl, binaryPath);
      result.health_after = {
        status: after.status,
        execution_mode: after.execution_mode,
      };
    }
    const evidence = {
      helper: HELPER_NAME,
      isolated: args.isolated,
      feature: args.feature,
      result,
    };
    await writeOut(args.out, evidence);
    process.stdout.write(`${JSON.stringify(evidence)}\n`);
  } catch (error) {
    if (error.skip) {
      await writeOut(args.out, {
        helper: HELPER_NAME,
        isolated: args.isolated,
        result: error.skip,
      });
      process.stdout.write(`${JSON.stringify(error.skip)}\n`);
      process.exitCode = 2;
      return;
    }
    throw error;
  } finally {
    await stopIsolated(isolated);
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${HELPER_NAME}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
