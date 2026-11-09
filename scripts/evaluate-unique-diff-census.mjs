#!/usr/bin/env node
/**
 * Immutable unique-diff census harness for /ce-optimize.
 * Prints one JSON object to stdout. Live `gh` is never a dependency.
 *
 * Live invariants are structural (recovery-by-name, Daytona hold-without-PR,
 * empty-base fail-closed, cursor/*-8400 never land, origin HEAD skipped).
 * They do not pin GitHub PR numbers, so board drift cannot false-fail a keep.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyUniqueRefs,
  isCursorPluginRemote,
  isOperationalRef,
  isRecoveryRef,
  listOriginRefs,
} from './classify-unique-refs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILE = path.join(ROOT, 'tests/provenance/unique-ref-census.test.mjs');
const CLASSIFIER = path.join(ROOT, 'scripts/classify-unique-refs.mjs');
const DAYTONA = 'fix/daytona-computer-use-readiness';

function flag(ok) {
  return ok ? 1 : 0;
}

function runNode(args, extraEnv = {}) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMANDER_TEST_ISOLATED: '1',
      DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
      ...extraEnv,
    },
  });
}

function measureCensusTests() {
  const started = performance.now();
  const result = runNode(['--test', '--test-reporter', 'tap', TEST_FILE]);
  const elapsed = performance.now() - started;
  const combined = `${result.stdout}\n${result.stderr}`;
  const failMatch = combined.match(/^# fail\s+(\d+)\s*$/m);
  const passMatch = combined.match(/^# pass\s+(\d+)\s*$/m);
  const testsMatch = combined.match(/^# tests\s+(\d+)\s*$/m);
  const failCount = failMatch ? Number(failMatch[1]) : result.status === 0 ? 0 : 1;
  const passCount = passMatch ? Number(passMatch[1]) : 0;
  const testCount = testsMatch ? Number(testsMatch[1]) : passCount + failCount;
  return {
    census_test_ms: Math.round(elapsed),
    tests_passed: flag(result.status === 0 && failCount === 0 && testCount > 0),
    test_fail_count: failCount,
    fixture_tests: testCount,
    test_stderr_tail: combined.trim().split('\n').slice(-8).join('\n'),
  };
}

function emptyBaseFailClosed() {
  const result = runNode([CLASSIFIER, `--repo=${ROOT}`, '--base=', '--json']);
  const combined = `${result.stderr}${result.stdout}`;
  return flag(result.status !== 0 && /base|fail closed|empty/i.test(combined));
}

export function collectLiveMismatches(classified) {
  const mismatches = [];
  const rows = classified?.refs ?? [];
  const byRef = new Map(rows.map((row) => [row.ref, row]));

  for (const row of rows) {
    if (row.ref === 'origin' || row.ref === 'HEAD' || row.ref === 'origin/HEAD') {
      mismatches.push(`origin-head-leaked:${row.ref}`);
    }
    if (isRecoveryRef(row.ref) && (row.class !== 'C' || row.disposition !== 'preserve')) {
      mismatches.push(`recovery-not-C:${row.ref}:${row.class}`);
    }
    if (
      isOperationalRef(row.ref) &&
      (row.class !== 'C' ||
        row.disposition !== 'preserve' ||
        row.pruneEligible !== false ||
        row.landCandidate !== false)
    ) {
      mismatches.push(`operational-not-preserved:${row.ref}`);
    }
    if (isCursorPluginRemote(row.ref) && row.landCandidate) {
      mismatches.push(`plugin-8400-land:${row.ref}`);
    }
  }

  const daytona = byRef.get(DAYTONA);
  // A retired branch is not a failed guard. Check the disposition only when
  // the ref is present, just like recovery and operational refs above.
  if (
    daytona &&
    (daytona.class !== 'A' ||
      daytona.disposition !== 'hold-without-pr' ||
      daytona.landCandidate ||
      daytona.missingPr)
  ) {
    mismatches.push(
      `daytona-not-hold:${daytona.class}/${daytona.disposition}/land=${daytona.landCandidate}`
    );
  }

  return mismatches;
}

function measureLiveCensus() {
  const started = performance.now();
  try {
    const refs = listOriginRefs(ROOT);
    const classified = classifyUniqueRefs({
      repoDir: ROOT,
      baseRef: 'origin/main',
      refs,
    });
    const mismatches = collectLiveMismatches(classified);
    const originHeadSkipped = flag(!refs.includes('origin') && !refs.includes('origin/HEAD'));
    return {
      live_census_ms: Math.round(performance.now() - started),
      live_census_ok: 1,
      live_ref_count: classified.refs.length,
      live_class_mismatches: mismatches.length,
      live_mismatch_names: mismatches,
      origin_head_skipped: originHeadSkipped,
      recovery_class_c: flag(
        classified.refs
          .filter((row) => isRecoveryRef(row.ref))
          .every((row) => row.class === 'C' && row.disposition === 'preserve')
      ),
      operational_refs_preserved: flag(
        !mismatches.some((name) => name.startsWith('operational-not-preserved:'))
      ),
      daytona_hold: flag(!mismatches.some((name) => name.startsWith('daytona-'))),
      plugin_8400_not_land: flag(!mismatches.some((name) => name.startsWith('plugin-8400-land:'))),
    };
  } catch (error) {
    return {
      live_census_ms: Math.round(performance.now() - started),
      live_census_ok: 0,
      live_ref_count: 0,
      live_class_mismatches: 1,
      live_mismatch_names: [`live-classify-error:${error.message}`],
      origin_head_skipped: 0,
      recovery_class_c: 0,
      operational_refs_preserved: 0,
      daytona_hold: 0,
      plugin_8400_not_land: 0,
    };
  }
}

export function evaluationExitCode(payload) {
  return payload.tests_passed === 1 &&
    payload.live_census_ok === 1 &&
    payload.empty_base_fail_closed === 1 &&
    payload.live_class_mismatches === 0 &&
    payload.origin_head_skipped === 1 &&
    payload.recovery_class_c === 1 &&
    payload.operational_refs_preserved === 1 &&
    payload.daytona_hold === 1 &&
    payload.plugin_8400_not_land === 1
    ? 0
    : 1;
}

function main() {
  const tests = measureCensusTests();
  const live = measureLiveCensus();
  const payload = {
    census_test_ms: tests.census_test_ms,
    tests_passed: tests.tests_passed,
    test_fail_count: tests.test_fail_count,
    fixture_tests: tests.fixture_tests,
    empty_base_fail_closed: emptyBaseFailClosed(),
    live_census_ms: live.live_census_ms,
    live_census_ok: live.live_census_ok,
    live_ref_count: live.live_ref_count,
    live_class_mismatches: live.live_class_mismatches,
    origin_head_skipped: live.origin_head_skipped,
    recovery_class_c: live.recovery_class_c,
    operational_refs_preserved: live.operational_refs_preserved,
    daytona_hold: live.daytona_hold,
    plugin_8400_not_land: live.plugin_8400_not_land,
  };
  if (tests.tests_passed !== 1) {
    process.stderr.write(`${tests.test_stderr_tail}\n`);
  }
  if (live.live_mismatch_names?.length) {
    process.stderr.write(`${live.live_mismatch_names.join('\n')}\n`);
  }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  return evaluationExitCode(payload);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
