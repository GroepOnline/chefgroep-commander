import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  hasStartupReconcile,
  rustCode,
} from '../../.cursor/skills/verify-commanderd-reconcile/helpers/source-latch.mjs';
import {
  assertTlcResult,
  assertRustResult,
} from '../../.cursor/skills/verify-commanderd-reconcile/helpers/check.mjs';

const body = (call, receiver = 'ledger') =>
  `pub fn run_stdio() { ${call} ${receiver}.persist()?; write_json_line(&ReadyEvent {event: "ready"}); }`;

test('source latch follows the real startup call across receivers and formatting', () => {
  assert.equal(
    hasStartupReconcile(
      fs.readFileSync(new URL('../../crates/commanderd/src/supervise.rs', import.meta.url), 'utf8')
    ),
    true
  );
  assert.equal(
    hasStartupReconcile(
      body('let result = self.ledger .\n reconcile_native_orphans ( );', 'self.ledger')
    ),
    true
  );
  assert.equal(
    hasStartupReconcile(body("let brace = '}'; ledger.reconcile_native_orphans();")),
    true
  );
  assert.equal(
    hasStartupReconcile(
      body('ledger.reconcile_native_orphans();').replace(
        'ledger.persist()?;',
        'ledger.persist_if_dirty()?;'
      )
    ),
    true
  );
});

test('comments, literals, other functions and conditional calls cannot satisfy startup latch', () => {
  for (const source of [
    body('// ledger.reconcile_native_orphans()\n'),
    body('/* outer /* nested */ ledger.reconcile_native_orphans() */'),
    body('let s = "ledger.reconcile_native_orphans()";'),
    body('let s = br###"ledger.reconcile_native_orphans()"###;'),
    body('if false { ledger.reconcile_native_orphans(); }'),
    `fn other() { ledger.reconcile_native_orphans(); } ${body('')}`,
    body('fn nested() { ledger.reconcile_native_orphans(); }'),
    'pub fn run_stdio() { write_json_line(&ReadyEvent {}); ledger.reconcile_native_orphans(); ledger.persist()?; }',
    body('ledger.reconcile_native_orphans();').replace('ledger.persist()?;', ''),
    body('std::mem::drop(|| ledger.reconcile_native_orphans());'),
    body('let delayed = || ledger.reconcile_native_orphans();'),
    body('false && ledger.reconcile_native_orphans();'),
    body('ignore!(ledger.reconcile_native_orphans());'),
    body('Some(1).map(|_| ledger.reconcile_native_orphans());'),
    body('ledger.reconcile_native_orphans();', 'different_ledger'),
  ])
    assert.equal(hasStartupReconcile(source), false, source);
  assert.throws(() => rustCode('/* nested /* unfinished */'), /unterminated/);
  assert.equal(
    hasStartupReconcile(
      body('ledger.reconcile_native_orphans();').replace(
        'ledger.persist()?;',
        'if false { ledger.persist()?; }'
      )
    ),
    false
  );
  assert.equal(
    hasStartupReconcile(
      body('ledger.reconcile_native_orphans();').replace(
        'ledger.persist()?;',
        'let deferred = || ledger.persist()?;'
      )
    ),
    false
  );
  assert.equal(
    hasStartupReconcile(
      body('ledger.reconcile_native_orphans();').replace(
        'ledger.persist()?;',
        'if false { ledger.persist_if_dirty()?; }'
      )
    ),
    false
  );
  assert.equal(
    hasStartupReconcile(
      body('ledger.reconcile_native_orphans();').replace(
        'ledger.persist()?;',
        'let deferred = || ledger.persist_if_dirty()?;'
      )
    ),
    false
  );
});

test('TLC success requires completion; every faithful invariant failure is fatal', () => {
  assert.doesNotThrow(() =>
    assertTlcResult({ status: 0, stdout: 'Model checking completed. No error has been found.' })
  );
  for (const result of [
    { status: 0, stdout: '' },
    { status: 12, stdout: 'Invariant TaskFollows is violated' },
    { status: null, signal: 'SIGTERM' },
    { status: 0, error: new Error('timeout') },
  ])
    assert.throws(() => assertTlcResult(result));
});

test('negative models must fail the intended invariant independently', () => {
  assert.doesNotThrow(() =>
    assertTlcResult({ status: 12, stdout: 'Invariant NativeCleared is violated' }, 'NativeCleared')
  );
  assert.throws(() =>
    assertTlcResult({ status: 12, stdout: 'Invariant TaskFollows is violated' }, 'NativeCleared')
  );
  assert.throws(() =>
    assertTlcResult({ status: 0, stdout: 'Invariant NativeCleared is violated' }, 'NativeCleared')
  );
  assert.throws(() =>
    assertTlcResult({ status: 1, stdout: 'Invariant NativeCleared is violated' }, 'NativeCleared')
  );
});

test('the Rust gate rejects zero tests and unexpected selections', () => {
  const name = 'runtime::tests::native_orphan_restart_matches_the_holding_rules';
  assert.doesNotThrow(() =>
    assertRustResult({
      status: 0,
      stdout: `test ${name} ... ok\ntest result: ok. 1 passed; 0 failed;`,
    })
  );
  for (const result of [
    { status: 0, stdout: 'test result: ok. 0 passed; 0 failed;' },
    { status: 0, stdout: 'test something_else ... ok\ntest result: ok. 1 passed; 0 failed;' },
    { status: 1, stdout: `test ${name} ... ok\ntest result: ok. 1 passed; 0 failed;` },
  ])
    assert.throws(() => assertRustResult(result));
});
