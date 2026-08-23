import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRunResult, newId } from '../../../packages/protocol/src/index.js';

export function cleanEnv(overlay = {}) {
  const allow = [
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
  const env = {};
  for (const key of allow) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, overlay);
  env.TERM = env.TERM || 'xterm';
  return env;
}

export class IsolatedSession extends EventEmitter {
  constructor({
    cwd,
    envOverlay = {},
    shell = process.env.SHELL || '/bin/sh',
    device_id,
    session_id,
    host = 'test',
  } = {}) {
    super();
    this.cwd = cwd;
    this.env = cleanEnv(envOverlay);
    this.shell = shell;
    this.jobs = new Map();
    this.nextJob = 1;
    this.device_id = device_id || newId('dev');
    this.session_id = session_id || newId('ses');
    this.host = host;
  }

  run(command, { timeoutMs = 10_000, wait = 'exit' } = {}) {
    return new Promise((resolve, reject) => {
      const jobId = `job_${this.nextJob++}`;
      const child = spawn(this.shell, ['-lc', command], {
        cwd: this.cwd,
        env: this.env,
        detached: true,
      });
      const job = {
        jobId,
        pid: child.pid,
        pgid: child.pid,
        stdout: '',
        stderr: '',
        started: Date.now(),
      };
      this.jobs.set(jobId, job);
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
        reject(Object.assign(new Error('timeout'), { jobId, status: 'timeout' }));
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
        if (wait === 'exit' || wait === 'timeout') {
          resolve(
            createRunResult({
              status: signal ? 'signaled' : 'exited',
              exit_code: code,
              signal,
              stdout: job.stdout,
              stderr: job.stderr,
              duration_ms: Date.now() - job.started,
              cwd: this.cwd,
              host: this.host,
              device_id: this.device_id,
              session_id: this.session_id,
              job_id: jobId,
              pid: job.pid,
              files_changed: [],
              snapshot_id: null,
              audit_id: null,
            }),
          );
        }
      });
    });
  }

  async execKeepCwd(command) {
    const marker = '__CG_CWD__';
    const result = await this.run(`${command}; pwd | sed "s|^|${marker}|"`);
    const lines = result.stdout.trim().split('\n');
    const pwdLine = [...lines].reverse().find((l) => l.startsWith(marker));
    if (pwdLine) this.cwd = pwdLine.slice(marker.length);
    return result;
  }

  cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    try {
      process.kill(-job.pgid, 'SIGTERM');
    } catch {
      try {
        process.kill(job.pid, 'SIGTERM');
      } catch {
        return false;
      }
    }
    return true;
  }
}
