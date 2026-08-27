export class IngressConfigError extends Error {
  constructor(message, code = 'INGRESS_CONFIG') {
    super(message);
    this.name = 'IngressConfigError';
    this.code = code;
  }
}

export function assertNever(value) {
  throw new IngressConfigError(`unhandled ingress variant: ${String(value)}`, 'UNHANDLED_VARIANT');
}
