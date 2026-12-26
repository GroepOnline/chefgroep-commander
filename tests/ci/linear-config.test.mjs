import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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
