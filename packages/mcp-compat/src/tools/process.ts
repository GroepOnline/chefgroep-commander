import os from 'os';
import { ProcessInfo, ServerResult } from '../types.js';
import { KillProcessArgsSchema } from './schemas.js';
import { getSharedSupervisor, pickAddress } from '../../../jobs/src/index.js';

export async function listProcesses(): Promise<ServerResult> {
  const supervisor = getSharedSupervisor();
  const jobs = supervisor.listJobs({ device_id: supervisor.device_id });
  const processes = jobs.map((job) => ({
    pid: job.pid,
    command: job.command,
    cpu: '-',
    memory: '-',
    job_id: job.job_id,
    session_id: job.session_id,
    state: job.state,
  })) as Array<ProcessInfo & { job_id: string; session_id: string; state: string }>;

  if (processes.length === 0) {
    return {
      content: [{ type: "text", text: `No commander jobs on this device (${os.hostname()})` }],
    };
  }

  return {
    content: [{
      type: "text",
      text: processes.map(p =>
        `job_id: ${p.job_id}, PID: ${p.pid}, session: ${p.session_id}, state: ${p.state}, Command: ${p.command}`
      ).join('\n')
    }],
  };
}

export async function killProcess(args: unknown): Promise<ServerResult> {
  const address = pickAddress(args);
  const supervisor = getSharedSupervisor();
  let job = null;

  if (address.job_id) {
    job = supervisor.resolveHandle(address);
  } else {
    const parsed = KillProcessArgsSchema.safeParse(args);
    if (!parsed.success) {
      return {
        content: [{ type: "text", text: `Error: Invalid arguments for kill_process: ${parsed.error}` }],
        isError: true,
      };
    }
    job = supervisor.resolveHandle({ ...address, pid: parsed.data.pid });
  }

  if (!job) {
    return {
      content: [{
        type: "text",
        text: 'Error: PID is not a local job on this device/session; refusing cross-device kill',
      }],
      isError: true,
    };
  }

  const ok = supervisor.cancel({
    device_id: job.device_id,
    session_id: job.session_id,
    job_id: job.job_id,
  });
  if (!ok) {
    return {
      content: [{ type: "text", text: `Error: Failed to kill job ${job.job_id}` }],
      isError: true,
    };
  }
  return {
    content: [{ type: "text", text: `Successfully terminated job ${job.job_id} (local PID ${job.pid})` }],
  };
}
