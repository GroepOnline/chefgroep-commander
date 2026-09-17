export class PolicyDeniedError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'PolicyDeniedError';
    this.code = 'POLICY_DENIED';
    this.capability = extra.capability ?? null;
    this.principal = extra.principal ?? null;
    this.action = extra.action ?? null;
    this.workload = extra.workload ?? null;
  }
}
