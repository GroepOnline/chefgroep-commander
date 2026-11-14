#!/usr/bin/env node
// One-shot, service-owned reconciler: schedule externally only after SPACE admission.
// Never turn TTL evidence on merely because this script is present.
//
// The reconciler only performs lifecycle cleanup, so it builds a provider with
// commands explicitly disabled. Command admission must never block expiry
// cleanup: a missing policy authorizer is a command-path problem, not a
// lifecycle problem. Deleting an expired sandbox still requires an
// independent ownership proof, which stays fail-closed.
import { createSpaceSandboxProvider } from '../packages/targets/src/index.js';

try {
  const provider = createSpaceSandboxProvider({ commandsEnabled: false });
  const result = await provider.reconcileExpired();
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.complete !== true || result.errors.length) process.exitCode = 1;
} catch (error) {
  process.stderr.write('SPACE expiry reconciliation failed: ' +
    (typeof error?.code === 'string' ? error.code : 'UNVERIFIED') + '\n');
  if (typeof error?.message === 'string') process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
