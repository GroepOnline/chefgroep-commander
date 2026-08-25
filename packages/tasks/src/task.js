import path from 'node:path';
import { newId } from '../../protocol/src/index.js';
import { isAgentType, UnsupportedAgentError } from './adapters.js';

export const TASK_STATUSES = Object.freeze(['running', 'done', 'failed', 'rejected']);
export const DEFAULT_TASK_TIMEOUT_MS = 15 * 60 * 1000;
export const MAX_TASK_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const MAX_TASK_PROMPT_CHARS = 20_000;

export class InvalidTaskError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidTaskError';
  }
}

export function normalizeTaskRequest(input = {}) {
  if (!input || typeof input !== 'object') throw new InvalidTaskError('task request must be an object');

  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) throw new InvalidTaskError('prompt is required');
  if (prompt.length > MAX_TASK_PROMPT_CHARS) {
    throw new InvalidTaskError(`prompt exceeds ${MAX_TASK_PROMPT_CHARS} characters`);
  }

  const agentType = input.agent_type ?? input.agentType;
  if (!isAgentType(agentType)) throw new UnsupportedAgentError(agentType);

  if (typeof input.cwd !== 'string' || input.cwd.trim().length === 0) {
    throw new InvalidTaskError('cwd is required');
  }
  const cwd = path.resolve(input.cwd);

  const rawTimeout = input.timeout_ms ?? input.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
  if (!Number.isInteger(rawTimeout) || rawTimeout < 1 || rawTimeout > MAX_TASK_TIMEOUT_MS) {
    throw new InvalidTaskError(`timeout_ms must be an integer between 1 and ${MAX_TASK_TIMEOUT_MS}`);
  }

  return {
    task_id: typeof input.task_id === 'string' && input.task_id ? input.task_id : newId('task'),
    agent_type: agentType,
    prompt,
    cwd,
    timeout_ms: rawTimeout,
  };
}

export function statusFromRunResult(result) {
  if (result?.status === 'exited' && result.exit_code === 0) return 'done';
  return 'failed';
}

export function createTaskResult(request, runResult, extra = {}) {
  const status = statusFromRunResult(runResult);
  return {
    task_id: request.task_id,
    agent_type: request.agent_type,
    cwd: request.cwd,
    status,
    result: runResult,
    error: status === 'failed' ? extra.error ?? null : null,
    evidence: {
      device_id: runResult?.device_id ?? null,
      session_id: runResult?.session_id ?? null,
      job_id: runResult?.job_id ?? null,
      snapshot_id: runResult?.snapshot_id ?? null,
      audit_id: runResult?.audit_id ?? null,
    },
  };
}
