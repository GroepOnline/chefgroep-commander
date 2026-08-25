import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_TYPES,
  DEFAULT_TASK_TIMEOUT_MS,
  MAX_TASK_PROMPT_CHARS,
} from '../packages/tasks/src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const manifestPath = path.join(repoRoot, 'docs/convergence/legacy-chef-commander.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

assert.deepEqual(AGENT_TYPES, manifest.agent_types, 'agent types drifted from legacy Commander contract');
assert.equal(
  DEFAULT_TASK_TIMEOUT_MS,
  manifest.default_timeout_ms,
  'default task timeout drifted from legacy Commander contract',
);
assert.equal(
  MAX_TASK_PROMPT_CHARS,
  manifest.prompt_max_chars,
  'prompt bound drifted from legacy Commander contract',
);

const requiredOwnership = {
  agent_invocation: 'migrated:packages/tasks',
  stable_task_identity: 'migrated:packages/tasks',
  bounded_output: 'owned:packages/jobs',
  process_group_cancel: 'owned:packages/jobs',
};
for (const [capability, owner] of Object.entries(requiredOwnership)) {
  assert.equal(manifest.capabilities[capability], owner, `${capability} has no canonical owner`);
}

function readLegacy(root, rel) {
  const target = path.join(root, rel);
  assert.ok(fs.existsSync(target), `legacy evidence missing: ${rel}`);
  return fs.readFileSync(target, 'utf8');
}

const arg = process.argv.find((value) => value.startsWith('--legacy='));
const legacyRoot = arg?.slice('--legacy='.length) || process.env.CHEF_VAULT_REPO || null;
if (legacyRoot) {
  const server = readLegacy(legacyRoot, 'packages/server/src/commander.ts');
  const runner = readLegacy(legacyRoot, 'scripts/chef-commander');
  const hmac = readLegacy(legacyRoot, 'packages/server/src/commander-hmac.ts');
  const panel = readLegacy(legacyRoot, 'frontend/src/components/CommanderPanel.tsx');

  for (const agent of manifest.agent_types) {
    assert.match(server, new RegExp(`['\"]${agent}['\"]`), `legacy server lost ${agent}`);
    assert.match(runner, new RegExp(`['\"]${agent}['\"]`), `legacy runner lost ${agent}`);
  }
  assert.match(server, /queue\.jsonl/, 'legacy task queue evidence missing');
  assert.match(runner, /start_new_session=True/, 'legacy process-group evidence missing');
  assert.match(runner, /TASK_TIMEOUT_SECS/, 'legacy timeout evidence missing');
  assert.match(hmac, /createHmac\(['\"]sha256['\"]/, 'legacy HMAC evidence missing');
  assert.match(panel, /CommanderPanel/, 'legacy Commander UI evidence missing');
}

console.log(JSON.stringify({
  ok: true,
  source: `${manifest.source_repository}@${manifest.source_commit}`,
  migrated_agent_types: AGENT_TYPES,
  legacy_source_checked: Boolean(legacyRoot),
}, null, 2));
