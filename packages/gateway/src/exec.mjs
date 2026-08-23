import { spawn } from 'node:child_process';

const ALLOW = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
];

export function childEnv(overlay = {}) {
  const env = {};
  for (const key of ALLOW) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, overlay);
  env.TERM = env.TERM || 'xterm-256color';
  return env;
}

export function runCommand({ command, cwd, timeoutMs = 10_000, envOverlay = {} }) {
  return new Promise((resolve, reject) => {
    const shell = process.env.SHELL || '/bin/sh';
    const child = spawn(shell, ['-lc', command], {
      cwd,
      env: childEnv(envOverlay),
      detached: true,
    });
    const job = { pid: child.pid, stdout: '', stderr: '', started: Date.now() };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      reject(Object.assign(new Error('timeout'), { status: 'timeout', pid: job.pid }));
    }, timeoutMs);
    child.stdout.on('data', (buf) => {
      job.stdout += buf.toString();
    });
    child.stderr.on('data', (buf) => {
      job.stderr += buf.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        status: signal ? 'signaled' : 'exited',
        exit_code: code,
        signal: signal || null,
        stdout: job.stdout,
        stderr: job.stderr,
        duration_ms: Date.now() - job.started,
        cwd,
        pid: job.pid,
      });
    });
  });
}
