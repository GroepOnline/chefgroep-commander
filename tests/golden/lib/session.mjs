import { newId } from '../../../packages/protocol/src/index.js';
import { Policy } from '../../../packages/policy/src/index.js';
import {
  JobSupervisor,
  buildChildEnv,
  evaluateWait,
} from '../../../packages/jobs/src/index.js';

/** Shared with packages/jobs. Explicit overlay; never `{...process.env}`. */
export function cleanEnv(overlay = {}) {
  return buildChildEnv(overlay);
}

export { evaluateWait };

export class IsolatedSession {
  constructor({
    cwd,
    envOverlay = {},
    shell = process.env.SHELL || '/bin/sh',
    device_id,
    session_id,
    host = 'test',
  } = {}) {
    this.envOverlay = envOverlay;
    this.shell = shell;
    this.jobs = new Map();
    this.device_id = device_id || newId('dev');
    this.session_id = session_id || newId('ses');
    this.host = host;
    this.supervisor = new JobSupervisor({
      device_id: this.device_id,
      host,
      policy: Policy.sandboxed({ capabilities: ['process.shell'] }),
    });
    const session = this.supervisor.openSession({
      device_id: this.device_id,
      session_id: this.session_id,
      cwd,
      envOverlay,
    });
    this.cwd = session.cwd;
    this.env = this.supervisor.sessionStore.childEnv(this.session_id);
  }

  run(command, { timeoutMs = 10_000, wait = 'exit', regex, idleMs } = {}) {
    const job = this.supervisor.spawnSync({
      device_id: this.device_id,
      session_id: this.session_id,
      command,
      shell: this.shell,
      cwd: this.cwd,
      envOverlay: this.envOverlay,
      timeoutMs,
      wait,
      regex,
      idleMs,
    });
    this.jobs.set(job.job_id, { jobId: job.job_id, pid: job.pid, pgid: job.pgid });
    return this.supervisor.waitFor(job, { wait, regex, idleMs, timeoutMs }).then((result) => {
      if (wait === 'exit' && result.status === 'timeout') {
        throw Object.assign(new Error('timeout'), { jobId: job.job_id, status: 'timeout' });
      }
      return result;
    });
  }

  async execKeepCwd(command) {
    const marker = '__CG_CWD__';
    const result = await this.run(`${command}; pwd | sed "s|^|${marker}|"`);
    const lines = result.stdout.trim().split('\n');
    const pwdLine = [...lines].reverse().find((l) => l.startsWith(marker));
    if (pwdLine) {
      this.cwd = pwdLine.slice(marker.length);
      this.supervisor.sessionStore.touchCwd(this.session_id, this.cwd);
    }
    return result;
  }

  cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    return this.supervisor.cancel({
      device_id: this.device_id,
      session_id: this.session_id,
      job_id: jobId,
    });
  }
}
