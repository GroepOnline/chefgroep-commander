/**
 * Disabled compatibility surface. OAuth is admission, not execution policy.
 * Do not restore local execution until typed actions use Commander policy,
 * bounded supervision and audit. No subprocess or loopback proxy belongs here.
 */
export const LOCAL_ACTION_DISABLED =
  'local_action disabled: Commander policy and audit integration required';

export class LocalActionRejection extends Error {
  constructor(message = LOCAL_ACTION_DISABLED) {
    super(message);
    this.name = 'LocalActionRejection';
  }
}

// Retained for old module callers; arguments and identities grant no execution.
export async function executeLocalCommand() {
  throw new LocalActionRejection();
}
