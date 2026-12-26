import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

function parseSimpleToml(content) {
  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"$/);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

test('.linear.toml pins the active Linear workspace and team', () => {
  const configPath = new URL('../../.linear.toml', import.meta.url);
  const config = parseSimpleToml(readFileSync(configPath, 'utf8'));
  assert.equal(config.workspace, '1groeponline');
  assert.equal(config.team_id, '1GR');
  assert.equal(config.issue_sort, 'priority');
});

test('lowercase PR template prompts for 1GR-* without retired CHEF-/CHE- prefixes', () => {
  const uppercasePath = new URL('../../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url);
  const templatePath = new URL('../../.github/pull_request_template.md', import.meta.url);
  assert.equal(existsSync(uppercasePath), false);
  const content = readFileSync(templatePath, 'utf8');
  assert.match(content, /1GR-/);
  assert.doesNotMatch(content, /\bCHEF?-/);
});
