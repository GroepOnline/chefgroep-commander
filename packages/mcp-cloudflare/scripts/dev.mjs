/**
 * Loopback wrangler dev plus the local_action child runner.
 * The runner binds 127.0.0.1 only. It is not started by npm run deploy.
 * Command execution requires ChefGroep Auth configured in this process.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLocalActionExecutor } from '../src/local-action.mjs';

const HOST = '127.0.0.1';
const PORT = 8789;
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const wranglerBin = fileURLToPath(
  new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url)
);

function executorSource() {
  const source = { ...process.env };
  const file = process.env.COMMANDER_OAUTH_SERVICE_TOKEN_FILE;
  if (file && !source.COMMANDER_OAUTH_SERVICE_TOKEN) {
    try {
      source.COMMANDER_OAUTH_SERVICE_TOKEN = readFileSync(file, 'utf8').trim();
    } catch {
      source.COMMANDER_OAUTH_SERVICE_TOKEN = '';
    }
  }
  return source;
}

function wranglerEnv(source) {
  const env = { WRANGLER_SEND_METRICS: 'false' };
  for (const [key, value] of Object.entries(source)) {
    if (/TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  return env;
}

const executor = createLocalActionExecutor(executorSource());
executor.listen(PORT, HOST, () => {
  const child = spawn(process.execPath, [wranglerBin, 'dev', '--ip', HOST, '--port', '8788'], {
    cwd: packageRoot,
    env: wranglerEnv(process.env),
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
