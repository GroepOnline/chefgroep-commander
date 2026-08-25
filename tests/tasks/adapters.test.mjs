import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_TYPES,
  UnsupportedAgentError,
  buildAgentInvocation,
} from '../../packages/tasks/src/index.js';

test('legacy agent ids are preserved without shell concatenation', () => {
  assert.deepEqual(AGENT_TYPES, ['cursor', 'codex', 'cline']);

  const cursor = buildAgentInvocation({
    agentType: 'cursor',
    prompt: 'fix it',
    cwd: '/work/repo',
  });
  assert.equal(cursor.executable, 'cursor-agent');
  assert.deepEqual(cursor.args, [
    '-p', '--force', '--trust', '--workspace', '/work/repo', '--output-format', 'text', 'fix it',
  ]);

  const codex = buildAgentInvocation({
    agentType: 'codex',
    prompt: 'fix it',
    cwd: '/work/repo',
  });
  assert.equal(codex.executable, 'codex');
  assert.deepEqual(codex.args.slice(0, 5), [
    'exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-C', '/work/repo',
  ]);

  const cline = buildAgentInvocation({
    agentType: 'cline',
    prompt: 'fix it',
    cwd: '/work/repo',
  });
  assert.deepEqual(cline, {
    executable: 'cline',
    args: ['-c', '/work/repo', '--auto-approve', 'true', 'fix it'],
  });
});

test('unknown agents fail at the task boundary', () => {
  assert.throws(
    () => buildAgentInvocation({ agentType: 'other', prompt: 'x', cwd: '/tmp' }),
    UnsupportedAgentError,
  );
});
