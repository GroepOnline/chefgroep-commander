#!/usr/bin/env node
// Shared input/output enumeration for the deterministic source-derived graph.
// The generator fingerprints exactly these tracked files; the staging contract
// refuses commits whose index and working tree disagree on them, so committed
// outputs always describe the committed source and --check cannot drift.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PLUGIN_SKILLS } from './package-chatgpt-plugin.mjs';

export const GRAPH_OUTPUTS = Object.freeze([
  'docs/graph/agent-graph.json',
  'docs/graph/agent-graph.dot',
  'docs/graph/agent-graph.html',
  'wiki/Code-Graph.md',
  'wiki/Agent-Graph.md',
]);

export function listTrackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root })
    .toString()
    .split('\0')
    .filter(Boolean)
    .sort();
}

// Declared input set restricted to git-tracked paths, before the
// worktree-existence filter. The staging contract guards this set: a tracked
// input deleted only in the working tree must still fail the contract, while
// an input staged for deletion and recreated untracked is consistently
// excluded from both the fingerprint and the guard. The generator hashes
// computeInputs (existing files only).
export function graphInputPaths(root, tracked = listTrackedFiles(root)) {
  const source = tracked.filter(
    (p) =>
      /^(packages\/[^/]+\/src\/|crates\/[^/]+\/src\/)/.test(p) &&
      /\.(?:js|mjs|cjs|ts|rs)$/.test(p)
  );
  const tests = tracked.filter((p) => /^tests\/.*\.test\.mjs$/.test(p));
  const agentConfigs = tracked.filter((p) => /^\.cursor\/skills\/[^/]+\/SKILL\.md$/.test(p));
  const pluginSkills = PLUGIN_SKILLS.map((name) => `packages/plugin/skills/${name}/SKILL.md`);
  return [
    ...new Set([
      ...source,
      ...tests,
      ...agentConfigs,
      ...pluginSkills,
      'scripts/package-chatgpt-plugin.mjs',
      'AGENTS.md',
      'README.md',
      'docs/DEVIN.md',
      '.devin/mcp_config.example.json',
      '.cursor/mcp.json',
      '.cursor/environment.json',
      '.compound-engineering/config.yaml',
      '.github/workflows/ci.yml',
      '.github/workflows/graph-refresh.yml',
      'Cargo.toml',
      'scripts/agent-graph-inputs.mjs',
      'scripts/generate-agent-graph.mjs',
      'scripts/graph-viewer.template.html',
      'crates/commanderd/Cargo.toml',
      'crates/protocol/Cargo.toml',
      ...tracked.filter((p) => /^packages\/[^/]+\/package\.json$/.test(p)),
    ]),
  ]
    .filter((p) => tracked.includes(p))
    .sort();
}

export function computeInputs(root, tracked = listTrackedFiles(root)) {
  return graphInputPaths(root, tracked).filter((p) => fs.existsSync(path.join(root, p)));
}
