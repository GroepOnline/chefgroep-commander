import { CommanderdClient } from '../../jobs/src/commanderd-client.js';
import { runResultFromNative } from '../../jobs/src/native-runner.js';
import { buildAgentInvocation } from './adapters.js';
import { normalizeTaskRequest, statusFromRunResult } from './task.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function taskState(status) {
  if (status === 'done') return 'exited';
  if (status === 'rejected') return 'cancelled';
  if (status === 'running') return 'running';
  return 'failed';
}

function recoveredStatus(state) {
  if (state === 'running') return 'running';
  if (state === 'exited') return 'done';
  if (state === 'cancelled') return 'rejected';
  return 'failed';
}

export class NativeTaskRunner {
  constructor({
    supervisor,
    binaries = {},
    commanderdPath,
    statePath,
    client = null,
    resultFromNative = runResultFromNative,
  } = {}) {
    if (!supervisor) throw new Error('NativeTaskRunner requires supervisor');
    this.supervisor = supervisor;
    this.binaries = { ...binaries };
    this.client =
      client ||
      new CommanderdClient({
        commanderdPath,
        statePath,
        deviceId: supervisor.device_id,
      });
    this._resultFromNative = resultFromNative;
    this.tasks = new Map();
  }

  _snapshot(meta) {
    const status = meta.cancelled
      ? 'rejected'
      : meta.error
        ? 'failed'
        : meta.finalResult
          ? statusFromRunResult(meta.finalResult)
          : 'running';
    return {
      task_id: meta.request.task_id,
      agent_type: meta.request.agent_type,
      cwd: meta.request.cwd,
      status,
      result: meta.finalResult || null,
      error: meta.error || null,
      evidence: {
        device_id: this.supervisor.device_id,
        session_id: meta.session_id || null,
        job_id: meta.job_id || null,
        snapshot_id: meta.finalResult?.snapshot_id ?? null,
        audit_id: meta.finalResult?.audit_id ?? null,
      },
    };
  }

  async _record(meta, status, reason = null) {
    await this.client.recordTask({
      task_id: meta.request.task_id,
      session_id: meta.session_id,
      job_id: meta.job_id,
      agent_type: meta.request.agent_type,
      cwd: meta.request.cwd,
      state: taskState(status),
      reason,
    });
  }

  async start(input) {
    const request = normalizeTaskRequest(input);
    const existing = this.tasks.get(request.task_id);
    if (existing) return this._snapshot(existing);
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
    const requestPolicy = this.supervisor.leasePolicy(input.principal ? { principal: input.principal } : {});
    const prepared = this.supervisor.prepareExec({
      session_id: session.session_id,
      executable: invocation.executable,
      args: invocation.args,
      cwd: request.cwd,
      policy: requestPolicy,
    });
    // Capture the request-scoped wall-time budget once at task start. The
    // request policy starts with this task and is shared with prepareExec, so
    // authorization and wall-time accounting cannot drift into separate leases.
    // (#56). The native poll loop stops on min(request timeout, task budget)
    // or a long-lived agent child would outlive the enforced budget.
    const budgetMs = requestPolicy.remainingWallTimeMs();
    const meta = {
      request,
      session_id: session.session_id,
      job_id: prepared.job_id,
      finalResult: null,
      error: null,
      cancelled: false,
      cancelAttempt: null,
      cancelSettled: null,
      startedAt: Date.now(),
      budgetMs,
      waiter: null,
    };
    this.tasks.set(request.task_id, meta);
    let spawned = false;
    try {
      await this.client.spawn(prepared);
      spawned = true;
      // machine.task invocations are noninteractive: a CLI such as `codex
      // exec` can wait for EOF after it has received its argv prompt. Close
      // only this native child's stdin; machine.run retains its explicit
      // writeStdin/closeStdin lifecycle in the jobs runner.
      await this.client.closeStdin(prepared.job_id);
    } catch (error) {
      meta.error = error instanceof Error ? error.message : String(error);
      if (spawned) {
        try {
          await this.client.cancel(prepared.job_id);
        } catch {
          // Preserve the initiating start failure. Native reconciliation owns
          // recovery if the cancellation transport is unavailable too.
        }
      }
      try {
        await this._record(meta, 'failed', meta.error);
      } catch {}
      return this._snapshot(meta);
    }
    // The child is now owned by the supervisor. Poll it regardless of whether
    // the running-state ledger write succeeds; otherwise a throwing _record
    // would leave a live agent process with nobody watching it to completion.
    try {
      await this._record(meta, 'running');
    } catch {}
    meta.waiter = this._watch(meta);
    return this._snapshot(meta);
  }

  async _watch(meta) {
    // Stop on whichever bound is tighter: the request timeout or the policy
    // wall-time budget captured at start. Mirrors the Node supervisor.
    const deadlineMs =
      meta.budgetMs == null
        ? meta.request.timeout_ms
        : Math.min(meta.request.timeout_ms, meta.budgetMs);
    while (!meta.cancelled && !meta.finalResult && !meta.error) {
      if (meta.cancelSettled) await meta.cancelSettled;
      if (meta.cancelled || meta.finalResult) break;
      const elapsed = Date.now() - meta.startedAt;
      if (elapsed >= deadlineMs) {
        const reason =
          meta.budgetMs != null &&
          deadlineMs === meta.budgetMs &&
          meta.budgetMs < meta.request.timeout_ms
            ? 'budget'
            : 'timeout';
        try {
          const snapshot = await this.client.cancel(meta.job_id);
          if (meta.cancelSettled) await meta.cancelSettled;
          if (meta.cancelled || meta.finalResult) break;
          meta.finalResult = this._resultFromNative(snapshot, {
            waitReason: 'timeout',
            durationMs: Date.now() - meta.startedAt,
            cwd: meta.request.cwd,
            host: this.supervisor.host,
          });
          meta.error = reason;
          await this._record(meta, 'failed', reason);
        } catch (error) {
          if (meta.cancelSettled) await meta.cancelSettled;
          if (meta.cancelled || meta.finalResult) break;
          meta.error = error instanceof Error ? error.message : String(error);
        }
        break;
      }
      try {
        const snapshot = await this.client.snapshot(meta.job_id, { includeOutput: false });
        if (meta.cancelSettled) await meta.cancelSettled;
        if (meta.cancelled || meta.finalResult) break;
        if (snapshot.state !== 'running') {
          const fullSnapshot = await this.client.snapshot(meta.job_id);
          if (meta.cancelSettled) await meta.cancelSettled;
          if (meta.cancelled || meta.finalResult) break;
          const result = this._resultFromNative(fullSnapshot, {
            durationMs: Date.now() - meta.startedAt,
            cwd: meta.request.cwd,
            host: this.supervisor.host,
          });
          meta.finalResult = result;
          const status = statusFromRunResult(result);
          await this._record(meta, status, status === 'failed' ? 'native_process_failed' : null);
          break;
        }
      } catch (error) {
        if (meta.cancelSettled) await meta.cancelSettled;
        if (meta.cancelled || meta.finalResult) break;
        let lost = false;
        try {
          const runtime = await this.client.runtime();
          const task = runtime.tasks?.find((item) => item.task_id === meta.request.task_id);
          if (task?.state === 'lost') {
            meta.error = task.reason || 'native task lost after commanderd restart';
            lost = true;
          }
        } catch {}
        if (!meta.error) meta.error = error instanceof Error ? error.message : String(error);
        if (!lost) {
          try {
            await this._record(meta, 'failed', meta.error);
          } catch {}
        }
        break;
      }
      await sleep(25);
    }
    return this._snapshot(meta);
  }

  async run(input) {
    const started = await this.start(input);
    const meta = this.tasks.get(started.task_id);
    if (meta?.waiter) await meta.waiter;
    return meta ? this._snapshot(meta) : started;
  }

  async status(taskId) {
    const meta = this.tasks.get(taskId);
    if (meta) return this._snapshot(meta);
    const runtime = await this.client.runtime();
    const task = runtime.tasks?.find((item) => item.task_id === taskId);
    if (!task) return null;
    return {
      task_id: task.task_id,
      agent_type: task.agent_type || null,
      cwd: task.cwd || null,
      status: recoveredStatus(task.state),
      result: null,
      error:
        task.reason || (task.state === 'lost' ? 'native task lost after commanderd restart' : null),
      evidence: {
        device_id: runtime.device_id,
        session_id: task.session_id || null,
        job_id: task.job_id || null,
        snapshot_id: null,
        audit_id: null,
      },
    };
  }

  async cancel(taskId) {
    const meta = this.tasks.get(taskId);
    if (!meta) return this.status(taskId);
    if (meta.cancelAttempt) {
      await meta.cancelAttempt;
      return this._snapshot(meta);
    }
    if (!meta.finalResult && !meta.cancelled) {
      const attempt = (async () => {
        const snapshot = await this.client.cancel(meta.job_id);
        meta.cancelled = true;
        meta.finalResult = this._resultFromNative(snapshot, {
          waitReason: 'cancel',
          durationMs: Date.now() - meta.startedAt,
          cwd: meta.request.cwd,
          host: this.supervisor.host,
        });
        await this._record(meta, 'rejected', 'cancelled');
      })();
      meta.cancelAttempt = attempt;
      meta.cancelSettled = attempt.catch(() => {});
      try {
        await attempt;
      } finally {
        if (meta.cancelAttempt === attempt) {
          meta.cancelAttempt = null;
          meta.cancelSettled = null;
        }
      }
    }
    return this._snapshot(meta);
  }

  async dispose() {
    await this.client.close();
  }
}
