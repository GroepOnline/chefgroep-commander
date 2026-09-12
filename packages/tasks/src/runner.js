import { JobSupervisor } from '../../jobs/src/supervisor.js';
import { buildAgentInvocation } from './adapters.js';
import { createTaskResult, normalizeTaskRequest, statusFromRunResult } from './task.js';

export class TaskRunner {
  constructor({ supervisor = null, binaries = {}, onEvent = null } = {}) {
    this.supervisor = supervisor || new JobSupervisor();
    this.binaries = { ...binaries };
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.tasks = new Map();
  }

  _emit(event) {
    if (event?.task_id && event?.type?.startsWith('task.')) {
      const status = event.status || (event.type === 'task.started' ? 'running' : 'failed');
      this.supervisor.runtimeLedger?.recordTask({ ...event, status });
    }
    this.onEvent?.(event);
  }

  _snapshot(meta) {
    const result = meta.finalResult || (meta.job ? this.supervisor.snapshot(meta.handle) : null);
    let status = 'running';
    if (meta.cancelled) status = 'rejected';
    else if (meta.error) status = 'failed';
    else if (result && result.status !== 'running') status = statusFromRunResult(result);
    return {
      task_id: meta.request.task_id,
      agent_type: meta.request.agent_type,
      cwd: meta.request.cwd,
      status,
      result,
      error: meta.error || null,
      evidence: {
        device_id: result?.device_id ?? this.supervisor.device_id ?? null,
        session_id: meta.session_id ?? null,
        job_id: meta.job_id ?? null,
        snapshot_id: result?.snapshot_id ?? null,
        audit_id: result?.audit_id ?? null,
      },
    };
  }

  start(input) {
    const request = normalizeTaskRequest(input);
    const existing = this.tasks.get(request.task_id);
    if (existing) return this._snapshot(existing);
    const session = this.supervisor.openSession({ cwd: request.cwd, owner: `task:${request.task_id}` });
    const invocation = buildAgentInvocation({
      agentType: request.agent_type, prompt: request.prompt, cwd: request.cwd, binaries: this.binaries,
    });
    const meta = { request, session_id: session.session_id, job_id: null, job: null, handle: null,
      finalResult: null, error: null, cancelled: false, waiter: null };
    this.tasks.set(request.task_id, meta);
    try {
      const job = this.supervisor.spawnSync({
        policy: input.principal ? this.supervisor.leasePolicy({ principal: input.principal }) : undefined,
        session_id: session.session_id, executable: invocation.executable, args: invocation.args,
        cwd: request.cwd, wait: 'exit', timeoutMs: request.timeout_ms,
      });
      meta.job = job;
      meta.job_id = job.job_id;
      meta.handle = { device_id: this.supervisor.device_id, session_id: session.session_id, job_id: job.job_id };
      this._emit({ type: 'task.started', task_id: request.task_id, agent_type: request.agent_type,
        cwd: request.cwd, session_id: session.session_id, job_id: job.job_id });
      meta.waiter = this.supervisor.waitFor(job, { wait: 'exit', timeoutMs: request.timeout_ms })
        .then((result) => {
          meta.finalResult = result;
          const task = this._snapshot(meta);
          this._emit({ type: `task.${task.status}`, ...task });
          return task;
        })
        .catch((error) => {
          meta.error = error instanceof Error ? error.message : String(error);
          const task = this._snapshot(meta);
          this._emit({ type: 'task.failed', ...task });
          return task;
        });
    } catch (error) {
      meta.error = error instanceof Error ? error.message : String(error);
    }
    return this._snapshot(meta);
  }

  status(taskId) {
    const meta = this.tasks.get(taskId);
    return meta ? this._snapshot(meta) : null;
  }

  cancel(taskId) {
    const meta = this.tasks.get(taskId);
    if (!meta) return null;
    if (!meta.finalResult && meta.handle) {
      meta.cancelled = true;
      this.supervisor.cancel(meta.handle);
      this._emit({ type: 'task.rejected', ...this._snapshot(meta) });
    }
    return this._snapshot(meta);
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
      type: 'task.started', task_id: request.task_id, agent_type: request.agent_type,
      cwd: request.cwd, session_id: session.session_id,
    });
    try {
      const { result } = await this.supervisor.run({
        policy: input.principal ? this.supervisor.leasePolicy({ principal: input.principal }) : undefined,
        session_id: session.session_id, executable: invocation.executable, args: invocation.args,
        cwd: request.cwd, wait: 'exit', timeoutMs: request.timeout_ms,
      });
      const task = createTaskResult(request, result);
      this._emit({ type: `task.${task.status}`, ...task });
      return task;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const task = {
        task_id: request.task_id, agent_type: request.agent_type, cwd: request.cwd,
        status: 'failed', result: null, error: message,
        evidence: { device_id: this.supervisor.device_id ?? null, session_id: session.session_id,
          job_id: null, snapshot_id: null, audit_id: null },
      };
      this._emit({ type: 'task.failed', ...task });
      return task;
    }
  }
}
