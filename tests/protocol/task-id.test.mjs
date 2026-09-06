import assert from 'node:assert/strict';
import test from 'node:test';
import { newId } from '../../packages/protocol/src/index.js';

test('task and execution ids are first-party protocol ids', () => {
  assert.match(newId('task'), /^task_[0-9a-f]{32}$/);
  assert.match(newId('op'), /^op_[0-9a-f]{32}$/);
  assert.match(newId('exec'), /^exec_[0-9a-f]{32}$/);
});
