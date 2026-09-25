/**
 * Loopback wrangler dev plus the local_action child runner.
 * The runner binds 127.0.0.1 only. It is not started by npm run deploy.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  LocalActionRejection,
  spawnLocalCommand,
  validateLocalCommand,
} from '../src/local-action.mjs';

const HOST = '127.0.0.1';
const PORT = 8789;
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const wranglerBin = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url)
);

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

const executor = createServer(async (request, response) => {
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
    const rejected =
      error instanceof LocalActionRejection ? error.message : 'rejected: command not allowed';
    response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ rejected }));
  }
});

executor.listen(PORT, HOST, () => {
  const child = spawn(process.execPath, [wranglerBin, 'dev', '--ip', HOST, '--port', '8788'], {
    cwd: packageRoot,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    stdio: 'inherit',
  });
  const stop = () => {
    if (!child.killed) child.kill('SIGTERM');
    executor.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  child.once('exit', (code) => {
    executor.close();
    process.exit(code ?? 0);
  });
});
