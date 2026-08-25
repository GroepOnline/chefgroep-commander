import { JobSupervisor } from '../../jobs/src/supervisor.js';
import { buildAgentInvocation } from './adapters.js';
import { createTaskResult, normalizeTaskRequest } from './task.js';

export class TaskRunner {
  constructor({ supervisor = null, binaries = {}, onEvent = null } = {}) {
    this.supervisor = supervisor || new JobSupervisor();
    this.binaries = { ...binaries };
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
  }

  _emit(event) {
    this.onEvent?.(event);
  }

  async run(input) {
    const request = normalizeTaskRequest(input);
    const session = this.supervisor.openSession({
      cwd: request.cwd,
      owner: `task:${request.task_id}`,
    });
    const invocation = buildAgentInvocation({
      agentType: request.agent_type,
      prompt: request.prompt,
      cwd: request.cwd,
      binaries: this.binaries,
    });

    this._emit({
      type: 'task.started',
      task_id: request.task_id,
      agent_type: request.agent_type,
      cwd: request.cwd,
      session_id: session.session_id,
    });

    try {
      const { result } = await this.supervisor.run({
        session_id: session.session_id,
        executable: invocation.executable,
        args: invocation.args,
        cwd: request.cwd,
        wait: 'exit',
        timeoutMs: request.timeout_ms,
      });
      const task = createTaskResult(request, result);
      this._emit({ type: `task.${task.status}`, ...task });
      return task;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const task = {
        task_id: request.task_id,
        agent_type: request.agent_type,
        cwd: request.cwd,
        status: 'failed',
        result: null,
        error: message,
        evidence: {
          device_id: this.supervisor.device_id ?? null,
          session_id: session.session_id,
          job_id: null,
          snapshot_id: null,
          audit_id: null,
        },
      };
      this._emit({ type: 'task.failed', ...task });
      return task;
    }
  }
}
