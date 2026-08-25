export const WAIT_POLICIES = Object.freeze(['exit', 'regex', 'idle', 'timeout']);

export class WaitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WaitError';
  }
}

export function assertWaitPolicy(wait) {
  const policy = wait ?? 'exit';
  if (!WAIT_POLICIES.includes(policy)) {
    throw new WaitError(`unknown wait policy ${JSON.stringify(wait)}`);
  }
  return policy;
}

/**
 * Decide whether a wait policy is satisfied.
 *
 * kill: true means the caller should SIGKILL the process group (exit+deadline).
 * wait=regex|idle|timeout hitting the deadline returns without killing, so the
 * job can keep running in the background.
 */
export function evaluateWait({
  wait = 'exit',
  regex = null,
  idleMs = 200,
  timeoutMs = null,
  budgetMs = null,
  started,
  lastOutputAt,
  output = '',
  exited = false,
  now = Date.now(),
} = {}) {
  const policy = assertWaitPolicy(wait);
  const wallHit = timeoutMs != null && now - started >= timeoutMs;
  const budgetHit = budgetMs != null && now - started >= budgetMs;
  const timedOut = wallHit || budgetHit;
  const timeoutReason = budgetHit && !wallHit ? 'budget' : 'timeout';

  if (policy === 'exit') {
    if (exited) return { done: true, reason: 'exit', kill: false };
    if (timedOut) return { done: true, reason: timeoutReason, kill: true };
    return { done: false, reason: null, kill: false };
  }

  if (policy === 'regex') {
    if (typeof regex !== 'string' || regex.length === 0) {
      throw new WaitError('wait=regex requires regex');
    }
    let re;
    try {
      re = new RegExp(regex);
    } catch (err) {
      throw new WaitError(`invalid wait regex: ${err.message}`);
    }
    if (re.test(output)) return { done: true, reason: 'regex', kill: false };
    if (exited) return { done: true, reason: 'exit', kill: false };
    if (timedOut) return { done: true, reason: timeoutReason, kill: false };
    return { done: false, reason: null, kill: false };
  }

  if (policy === 'idle') {
    const idleFor = now - (lastOutputAt ?? started);
    if (exited) return { done: true, reason: 'exit', kill: false };
    if (idleFor >= idleMs) return { done: true, reason: 'idle', kill: false };
    if (timedOut) return { done: true, reason: timeoutReason, kill: false };
    return { done: false, reason: null, kill: false };
  }

  // timeout: return when the deadline hits; do not wait for exit; do not kill.
  if (exited) return { done: true, reason: 'exit', kill: false };
  if (timedOut) return { done: true, reason: timeoutReason, kill: false };
  return { done: false, reason: null, kill: false };
}
