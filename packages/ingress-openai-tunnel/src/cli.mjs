#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { defaultIngressConfigPath } from '../../ingress/src/registry.mjs';
import { OpenAiTunnelRuntime } from './runtime.mjs';
import { redactAdapterText } from './redact.mjs';
import { secretValuesFrom } from './secrets.mjs';

function usage() {
  return 'usage: commander-ingress-openai-tunnel <start|stop|restart|status|health|ready|version> [--config path]';
}

function print(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}

const args = process.argv.slice(2);
const command = args[0];
const configFlag = args.indexOf('--config');
const configPath =
  configFlag >= 0 ? args[configFlag + 1] : process.env.COMMANDER_INGRESS_CONFIG || defaultIngressConfigPath();

const COMMANDS = new Set(['start', 'stop', 'restart', 'status', 'health', 'ready', 'version']);

if (!command || command === '--help' || command === '-h') {
  console.error(usage());
  process.exit(command ? 0 : 2);
}

if (!COMMANDS.has(command)) {
  process.stderr.write(`${usage()}\n`);
  process.exit(2);
}

let raw = '{"adapters":[]}';
try {
  raw = fs.readFileSync(path.resolve(configPath), 'utf8');
} catch (err) {
  if (command !== 'status' && command !== 'version') {
    console.error(redactAdapterText(`ingress config unreadable: ${err.message}`));
    process.exit(1);
  }
}

const runtime = new OpenAiTunnelRuntime();

try {
  if (command === 'version' && !fs.existsSync(configPath)) {
    print({ type: 'openai-secure-mcp-tunnel', version: null, state: 'stopped' });
    process.exit(0);
  }
  await runtime.load(raw, { buildPlan: command === 'start' || command === 'stop' || command === 'restart' });
} catch (err) {
  if (command === 'status' || command === 'health' || command === 'ready' || command === 'version') {
    print({
      adapter_id: null,
      type: 'openai-secure-mcp-tunnel',
      state: 'stopped',
      healthy: false,
      ready: false,
      last_error_class: err.code || 'config',
    });
    process.exit(0);
  }
  console.error(redactAdapterText(err.message));
  process.exit(1);
}

let closing = false;
let exitCode = 0;
let keepAlive = null;
let shutdownPromise = null;
async function shutdown(signal) {
  if (closing) return shutdownPromise;
  closing = true;
  if (keepAlive) {
    clearInterval(keepAlive);
    keepAlive = null;
  }
  shutdownPromise = (async () => {
    try {
      await runtime.stop();
    } finally {
      print({ event: 'commander.ingress.stopped', signal, ...runtime.snapshot() });
      process.exit(exitCode);
    }
  })();
  return shutdownPromise;
}

function registerSignalHandlers() {
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

async function handleStartupError(err) {
  exitCode = 1;
  const alreadyClosing = closing;
  closing = true;
  const secretValues = secretValuesFrom(runtime._secrets || {});
  const redactedMessage = redactAdapterText(
    err instanceof Error ? err.message : String(err),
    secretValues,
  );
  if (alreadyClosing) {
    process.stderr.write(`${redactedMessage}\n`);
    if (shutdownPromise) {
      try {
        await shutdownPromise;
      } catch {
        /* best-effort wait for in-flight shutdown */
      }
    }
    process.exit(1);
  }
  try {
    await runtime.stop();
  } catch {
    /* best-effort cleanup after startup failure */
  }
  process.stderr.write(`${redactedMessage}\n`);
  process.exit(1);
}

switch (command) {
  case 'start': {
    registerSignalHandlers();
    let snapshot;
    try {
      snapshot = await runtime.start();
    } catch (err) {
      await handleStartupError(err);
      break;
    }
    if (closing) break;
    print({ event: 'commander.ingress.ready', ...snapshot });
    // In managed-runtime mode the tunnel-client runs detached, so there is no
    // foreground child keeping the supervisor alive. Hold the event loop open
    // so systemd sees the unit stay active and `stop` can drive `runtimes stop`.
    if (snapshot.use_managed_runtime) {
      keepAlive = setInterval(() => {}, 60_000);
    }
    break;
  }
  case 'stop':
    print(await runtime.stop());
    break;
  case 'restart': {
    registerSignalHandlers();
    let snapshot;
    try {
      snapshot = await runtime.restart();
    } catch (err) {
      await handleStartupError(err);
      break;
    }
    if (closing) break;
    print(snapshot);
    break;
  }
  case 'status':
    print(runtime.snapshot());
    break;
  case 'health':
    print(await runtime.health());
    break;
  case 'ready':
    print(await runtime.ready());
    break;
  case 'version':
    print({ version: runtime.snapshot().version, adapter_id: runtime.snapshot().adapter_id });
    break;
  default:
    console.error(usage());
    process.exit(2);
}
