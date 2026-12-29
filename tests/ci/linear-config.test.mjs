import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function stripYamlComments(raw) {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');
}

test('.linear.toml pins the active 1groeponline / 1GR Linear workspace and team', () => {
  const linearTomlPath = path.join(root, '.linear.toml');
  assert.ok(existsSync(linearTomlPath), '.linear.toml must exist at repository root');

  const content = readFileSync(linearTomlPath, 'utf8');
  assert.match(content, /^workspace\s*=\s*"1groeponline"\s*$/m);
  assert.match(content, /^team_id\s*=\s*"1GR"\s*$/m);
  assert.match(content, /^issue_sort\s*=\s*"priority"\s*$/m);
});

test('PR template includes the Linear, Notion, and Cloudflare integration checklist', () => {
  const templatePath = path.join(root, '.github/pull_request_template.md');
  assert.ok(existsSync(templatePath), '.github/pull_request_template.md must exist');

  const content = readFileSync(templatePath, 'utf8');
  assert.match(content, /^## Integration Checklist$/m);
  assert.match(content, /1GR-XXXX/);
  assert.match(content, /Notion/i);
  assert.match(content, /CI-failure ledger/i);
  assert.match(content, /packages\/mcp-cloudflare\/wrangler\.jsonc/);
  assert.match(content, /commander-dev-edge/);
});

test('linear-linkage.yml runs natively with SHA-pinned github-script, 1GR enforcement, scoped permissions, and OCI fallback selector', () => {
  const workflowPath = path.join(root, '.github/workflows/linear-linkage.yml');
  const content = stripYamlComments(readFileSync(workflowPath, 'utf8'));

  // Public repository chefgroep-commander cannot call reusable workflows in
  // private repository GroepOnline/.github (GitHub Actions rejects with 0 jobs).
  assert.doesNotMatch(content, /GroepOnline\/\.github\/\.github\/workflows\/linear-linkage-reusable\.yml/);
  assert.doesNotMatch(content, /78fc7281ac7a56a805e158130e7f5aaa4327ba89/);
  assert.match(
    content,
    /^\s*uses:\s*actions\/github-script@[0-9a-f]{40}\s*$/m
  );
  assert.match(content, /^permissions:\s*\{\}\s*$/m);
  assert.match(content, /^    permissions:\n      contents: read\n      pull-requests: read\s*$/m);
  assert.match(content, /^\s*LINKAGE_TEAM_PREFIX:\s*'1GR'\s*$/m);
  assert.match(content, /^\s*LINKAGE_ENFORCE:\s*'true'\s*$/m);
  assert.match(
    content,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/
  );
  assert.match(content, /vars\.COMMANDER_CI_RUNNER_GROUP/);
});

test('no workflow in .github/workflows uses ubuntu-latest', () => {
  const workflowsDir = path.join(root, '.github/workflows');
  const files = readdirSync(workflowsDir)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .sort();
  assert.ok(files.length > 0, 'expected at least one workflow file');

  for (const file of files) {
    const content = stripYamlComments(readFileSync(path.join(workflowsDir, file), 'utf8'));
    assert.doesNotMatch(
      content,
      /\bubuntu-latest\b/,
      `${file}: workflow must not use ubuntu-latest`
    );
  }
});
