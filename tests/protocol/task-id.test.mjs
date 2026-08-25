import assert from 'node:assert/strict';
import test from 'node:test';
import { newId } from '../../packages/protocol/src/index.js';

test('task ids are first-party protocol ids', () => {
  assert.match(newId('task'), /^task_[0-9a-f]{32}$/);
});
