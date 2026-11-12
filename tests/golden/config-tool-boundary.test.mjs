import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONFIG_FIELD_KEYS,
  TOOL_EXCLUDED_CONFIG_KEYS,
  isConfigFieldKey,
  isToolSettableConfigKey,
} from '../../packages/mcp-compat/src/config-field-definitions.ts';

test('safety config fields are not settable via agent tool calls', () => {
  assert.equal(isToolSettableConfigKey('allowedDirectories'), false);
  assert.equal(isToolSettableConfigKey('blockedCommands'), false);
  for (const key of CONFIG_FIELD_KEYS) {
    if (TOOL_EXCLUDED_CONFIG_KEYS.has(key)) {
      assert.equal(isConfigFieldKey(key), true, `${key} stays a defined field`);
    } else {
      assert.equal(isToolSettableConfigKey(key), true, `${key} remains tool-settable`);
    }
  }
  assert.equal(isToolSettableConfigKey('not-a-real-key'), false);
});
