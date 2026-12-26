import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

function parseSimpleToml(content) {
  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)')(?:\s*#.*)?$/);
    if (match) values[match[1]] = match[2] ?? match[3];
  }
  return values;
}

test('parseSimpleToml supports double quotes, single quotes, and inline comments', () => {
  const parsed = parseSimpleToml(`
    # full-line comment
    workspace = "1groeponline" # inline comment
    team_id = '1GR' # single-quoted with comment
    issue_sort = 'priority'
    with_hash = "value # inside quotes" # trailing comment
    empty_value = "" # empty string
  `);
  assert.deepEqual(parsed, {
    workspace: '1groeponline',
    team_id: '1GR',
    issue_sort: 'priority',
    with_hash: 'value # inside quotes',
    empty_value: '',
  });
});

test('.linear.toml pins the active 1groeponline / 1GR Linear workspace and team', () => {
  const configPath = new URL('../../.linear.toml', import.meta.url);
  assert.ok(existsSync(configPath), '.linear.toml must exist at repository root');
  const config = parseSimpleToml(readFileSync(configPath, 'utf8'));
  assert.equal(config.workspace, '1groeponline');
  assert.equal(config.team_id, '1GR');
  assert.equal(config.issue_sort, 'priority');
});

test('lowercase PR template prompts for 1GR-* without retired CHEF-/CHE- prefixes', () => {
  const githubDir = new URL('../../.github/', import.meta.url);
  const entries = readdirSync(githubDir);
  assert.equal(entries.includes('PULL_REQUEST_TEMPLATE.md'), false);
  assert.equal(entries.includes('pull_request_template.md'), true);
  const templatePath = new URL('../../.github/pull_request_template.md', import.meta.url);
  const content = readFileSync(templatePath, 'utf8');
  assert.match(content, /1GR-/);
  assert.doesNotMatch(content, /\bCHEF?-/);
});

test('PR template includes the Linear, Notion, and Cloudflare integration checklist', () => {
  const templatePath = new URL('../../.github/pull_request_template.md', import.meta.url);
  assert.ok(existsSync(templatePath), '.github/pull_request_template.md must exist');

  const content = readFileSync(templatePath, 'utf8');
  assert.match(content, /^## Integration Checklist$/m);
  assert.match(content, /1GR-XXXX/);
  assert.match(content, /Notion/i);
  assert.match(content, /CI-failure ledger/i);
  assert.match(content, /packages\/mcp-cloudflare\/wrangler\.jsonc/);
  assert.match(content, /commander-dev-edge/);
});
