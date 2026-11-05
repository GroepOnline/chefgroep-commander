import test from 'node:test';

// Artifact-build/install tests exercise bash, npm, git and tar — not
// Node-version APIs. The node-compat lane re-runs the suite on the minimum
// supported Node patch and sets COMMANDER_TEST_SKIP_EXPENSIVE_BUILDS=1 so
// those builds run once (in node-tests on the primary Node) instead of twice.
export const buildTest =
  process.env.COMMANDER_TEST_SKIP_EXPENSIVE_BUILDS === '1' ? test.skip : test;
