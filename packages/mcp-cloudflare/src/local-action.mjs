/**
 * Local command runner for the loopback wrangler-dev Worker.
 * No shell. The child environment is PATH only.
 * Callers must already hold a ChefGroep Auth execute identity.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { ChefAuthError, identityMayExecute, requireExecuteIdentity } from './chef-auth.mjs';

export const LOCAL_ACTION_URL = 'http://127.0.0.1:8789/run';
const MAX_COMMAND_CHARS = 200;
const MAX_OUTPUT_BYTES = 16 * 1024;
const TIMEOUT_MS = 5000;
const SHELL_METACHARACTERS = /[;|&`$()<>\n\r]/;
const REJECTED_BASENAMES = new Set(['rm', 'sh', 'bash', 'zsh', 'dash', 'busybox']);

export class LocalActionRejection extends Error {
  constructor(message) {
    super(message);
    this.name = 'LocalActionRejection';
  }
}

function basename(argv0) {
  const slash = argv0.lastIndexOf('/');
  return slash === -1 ? argv0 : argv0.slice(slash + 1);
}

export function validateLocalCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') {
    throw new LocalActionRejection('rejected: empty command');
  }
  if (command.length > MAX_COMMAND_CHARS) {
    throw new LocalActionRejection('rejected: command exceeds 200 characters');
  }
  if (SHELL_METACHARACTERS.test(command)) {
    throw new LocalActionRejection('rejected: shell metacharacters');
  }
  const argv = command
    .trim()
    .split(/[ \t]+/)
    .filter((part) => part.length > 0);
  if (argv.length === 0) {
    throw new LocalActionRejection('rejected: empty command');
  }
  if (REJECTED_BASENAMES.has(basename(argv[0]))) {
    throw new LocalActionRejection('rejected: command not allowed');
  }
  return { command: command.trim(), argv };
}

function isUnimplemented(error) {
  const message = String(error?.message ?? error);
  return /not implemented/i.test(message) || message.includes('ERR_METHOD_NOT_IMPLEMENTED');
}

export function spawnLocalCommand(checked) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(checked.argv[0], checked.argv.slice(1), {
        shell: false,
        cwd: '/tmp',
        env: { PATH: '/usr/bin:/bin' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;
    const push = (chunk) => {
      if (size >= MAX_OUTPUT_BYTES) return;
      const bytes = Buffer.from(chunk);
      const room = MAX_OUTPUT_BYTES - size;
      chunks.push(bytes.subarray(0, room));
      size += Math.min(bytes.length, room);
      if (bytes.length > room) child.kill('SIGKILL');
    };
    child.stdout?.on('data', push);
    child.stderr?.on('data', push);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, TIMEOUT_MS);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    child.once('error', (error) => finish(error));
    child.once('close', (code) => {
      finish(null, {
        command: checked.command,
        exitCode: code ?? 124,
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

async function executeViaLoopback(command, authorization) {
  const headers = { 'content-type': 'application/json' };
  if (authorization) headers.authorization = authorization;
  const response = await fetch(LOCAL_ACTION_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ command }),
    signal: AbortSignal.timeout(TIMEOUT_MS + 1000),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new LocalActionRejection(payload.rejected || 'rejected: ChefGroep Auth required');
  }
  return {
    command: payload.command,
    exitCode: payload.exit_code,
    output: payload.output,
  };
}

export async function executeLocalCommand(command, { identity, authorization } = {}) {
  if (!identityMayExecute(identity)) {
    throw new LocalActionRejection('rejected: ChefGroep Auth required');
  }
  const checked = validateLocalCommand(command);
  try {
    return await spawnLocalCommand(checked);
  } catch (error) {
    if (!isUnimplemented(error)) throw error;
    return executeViaLoopback(checked.command, authorization);
  }
}

export function formatLocalAction(result) {
  return `command: ${result.command}\nexit_code: ${result.exitCode}\noutput:\n${result.output}`;
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

export function createLocalActionExecutor(source) {
  return createServer(async (request, response) => {
    if (!isLoopback(request.socket.remoteAddress)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    if (request.method !== 'POST' || request.url !== '/run') {
      response.writeHead(404).end('Not Found');
      return;
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 1024) {
        response.writeHead(413).end('Payload Too Large');
        return;
      }
      chunks.push(chunk);
    }

    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      response.writeHead(400).end('Bad Request');
      return;
    }

    try {
      await requireExecuteIdentity(request.headers.authorization, source);
      const checked = validateLocalCommand(body.command);
      const result = await spawnLocalCommand(checked);
      response.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      response.end(
        JSON.stringify({
          command: result.command,
          exit_code: result.exitCode,
          output: result.output,
        })
      );
    } catch (error) {
      const status = error instanceof ChefAuthError ? error.status : 400;
      const rejected =
        error instanceof LocalActionRejection || error instanceof ChefAuthError
          ? error.message
          : 'rejected: command not allowed';
      response.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        ...(error instanceof ChefAuthError ? { 'www-authenticate': 'Bearer' } : {}),
      });
      response.end(JSON.stringify({ rejected }));
    }
  });
}
