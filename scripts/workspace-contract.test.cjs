const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workspace = fs.readFileSync(path.join(__dirname, '../docs/WORKSPACE.md'), 'utf8');

function verifyIsolation(source) {
  const sections = source.split(/^## Isolation and stack procedure[ \t]*$/m);
  assert.equal(sections.length, 2, 'WORKSPACE must have one isolation section');
  const section = sections[1].split(/^## /m)[0];
  assert.match(section, /Joep isolates with registered linked worktrees under\s+`\.\.\/(?:\.)?worktrees\/chefgroep-commander\/`/);
  assert.match(section, /Do not nest (?:`\.worktrees\/`|linked worktrees) inside the\s+product checkout/);
  assert.match(section, /sequential checkout of one pull-request head on the agent VM/);
  assert.match(section, /STACK-READY/);
  assert.doesNotMatch(section, /vendor a `pstack\/` tree and treat Origin `gh stack` as required/);
  assert.match(section, /does not vendor a `pstack\/` tree/);
  assert.match(section, /worktree remove --force/);
}

test('WORKSPACE isolation guarantees are present in the operative section', () => {
  verifyIsolation(workspace);
  verifyIsolation(workspace.replace('../worktrees/chefgroep-commander/', '../.worktrees/chefgroep-commander/').replace('Do not nest linked worktrees', 'Do not nest `.worktrees/`'));
});

test('removing an operative guarantee fails despite historical text elsewhere', () => {
  const mutations = [
    workspace.replace(/Joep isolates with registered linked worktrees under\s+`\.\.\/(?:\.)?worktrees\/chefgroep-commander\/`/, 'Joep isolates with linked worktrees at an unspecified location'),
    workspace.replace(/Do not nest (?:`\.worktrees\/`|linked worktrees) inside the\s+product checkout/, 'Nested checkouts are fine'),
    workspace.replace('sequential checkout of one pull-request head on the agent VM', 'concurrent unspecified workspaces'),
    workspace.replace('STACK-READY', 'STACK-UNVERIFIED'),
    workspace.replace('does not vendor a `pstack/` tree', 'does vendor a `pstack/` tree'),
    workspace.replace('worktree remove --force', 'worktree remove --unsafe'),
  ];
  for (const [index, mutated] of mutations.entries()) {
    assert.notEqual(mutated, workspace, `Mutation ${index + 1} must alter source`);
    assert.throws(() => verifyIsolation(mutated), { name: 'AssertionError' }, `Mutation ${index + 1} must fail closed`);
  }
});
