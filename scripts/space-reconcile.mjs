#!/usr/bin/env node
// One-shot, service-owned reconciler: schedule externally only after SPACE admission.
// Never turn TTL evidence on merely because this script is present.
import { createSpaceSandboxProvider } from '../packages/targets/src/index.js';

try {
  const result = await createSpaceSandboxProvider().reconcileExpired();
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.complete !== true || result.errors.length) process.exitCode = 1;
} catch (error) {
  process.stderr.write('SPACE expiry reconciliation failed: ' +
    (typeof error?.code === 'string' ? error.code : 'UNVERIFIED') + '\n');
  process.exitCode = 1;
}
