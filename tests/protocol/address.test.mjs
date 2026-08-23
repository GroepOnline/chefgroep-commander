import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AddressError,
  formatAddress,
  isPidOnlyRoute,
  makeAddress,
  newId,
  parseAddress,
} from '../../packages/protocol/src/index.js';

test('parses device_id/session_id/job_id', () => {
  const a = parseAddress('dev_abc/ses_def/job_123a');
  assert.deepEqual(a, {
    device_id: 'dev_abc',
    session_id: 'ses_def',
    job_id: 'job_123a',
  });
  assert.equal(formatAddress(a), 'dev_abc/ses_def/job_123a');
});

test('rejects PID-only routing', () => {
  assert.equal(isPidOnlyRoute(4321), true);
  assert.equal(isPidOnlyRoute('4321'), true);
  assert.equal(isPidOnlyRoute('pid:4321'), true);
  assert.throws(() => parseAddress('4321'), AddressError);
  assert.throws(() => parseAddress('12345'), /PID-only/);
  assert.throws(() => parseAddress('pid:99'), AddressError);
});

test('rejects missing, extra, or numeric segments', () => {
  assert.throws(() => parseAddress('dev_a/ses_b'), AddressError);
  assert.throws(() => parseAddress('dev_a/ses_b/job_c/extra'), AddressError);
  assert.throws(() => makeAddress({ device_id: 'dev_a', session_id: 'ses_b', job_id: '9' }), /PID-shaped/);
  assert.throws(
    () => makeAddress({ device_id: 'dev_a', session_id: '12', job_id: 'job_c' }),
    /PID-shaped/,
  );
});

test('newId values are valid address segments', () => {
  const address = makeAddress({
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
  });
  assert.equal(isPidOnlyRoute(address.job_id), false);
  assert.match(formatAddress(address), /^dev_[0-9a-f]{32}\/ses_[0-9a-f]{32}\/job_[0-9a-f]{32}$/);
});
