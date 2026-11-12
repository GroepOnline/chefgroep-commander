import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POLICY_CLASSES,
  Policy,
  PolicyDeniedError,
  parseCapability,
} from '../../packages/policy/src/index.js';

test('MCP default is sandboxed: no egress, no secrets, exec sandboxed', () => {
  const policy = Policy.forMcp({
    allowedDirectories: ['/tmp/work'],
    principal: { id: 'chatgpt', kind: 'chatgpt' },
  });
  assert.equal(policy.class, 'sandboxed');
  assert.ok(POLICY_CLASSES.includes(policy.class));
  assert.equal(policy.principal.kind, 'chatgpt');
  policy.assertExec();
  policy.assertNetwork('none');
  assert.throws(() => policy.assertNetwork('restricted'), PolicyDeniedError);
  assert.throws(() => policy.assertSecret('github'), PolicyDeniedError);
  assert.throws(() => policy.assertService('restart:chef-foo'), PolicyDeniedError);
  assert.equal(policy.worldOpen('read'), false);
  assert.equal(policy.worldOpen('write'), false);
});

test('trusted class is distinct and may grant secrets, restricted egress, services', () => {
  const policy = Policy.trusted({
    principal: { id: 'host-admin', kind: 'human' },
    allowedDirectories: ['/tmp/work'],
    capabilities: ['secrets.use:demo', 'system.service:restart:chef-*'],
  });
  assert.equal(policy.class, 'trusted');
  policy.assertExec();
  policy.assertNetwork('restricted');
  policy.assertSecret('demo');
  policy.assertService('restart:chef-bar');
  assert.throws(
    () => Policy.sandboxed({ capabilities: ['secrets.use:demo'] }),
    PolicyDeniedError,
  );
});

test('system.service wildcard requires a trailing star; bare qualifiers match exactly', () => {
  const policy = Policy.trusted({
    principal: { id: 'svc-admin', kind: 'human' },
    capabilities: ['system.service:docker', 'system.service:restart:user:commander-*'],
  });
  policy.assertService('docker');
  policy.assertService('restart:user:commander-gateway.service');
  assert.throws(() => policy.assertService('dockerd-evil'), PolicyDeniedError);
  assert.throws(() => policy.assertService('docker.socket'), PolicyDeniedError);
  assert.throws(
    () => policy.assertService('restart:user:commander'),
    PolicyDeniedError,
  );
});

test('bare system.service grant is skipped, not dereferenced, so later grants still match', () => {
  const policy = Policy.trusted({
    principal: { id: 'svc-admin', kind: 'human' },
    capabilities: ['system.service', 'system.service:restart:user:commander-*'],
  });
  policy.assertService('restart:user:commander-gateway.service');
  assert.throws(() => policy.assertService('docker'), PolicyDeniedError);
});

test('capability parser accepts ADR-0003 forms', () => {
  const cap = parseCapability('fs.read:/srv/foo/**');
  assert.equal(cap.kind, 'fs.read');
  assert.equal(cap.qualifier, '/srv/foo/**');
  assert.equal(parseCapability('process.exec:sandboxed').qualifier, 'sandboxed');
  assert.equal(parseCapability('network.egress:none').qualifier, 'none');
});

test('withAllowedDirectories keeps extra trusted grants across clone', () => {
  const policy = Policy.trusted({
    principal: { id: 'clone-admin', kind: 'human' },
    allowedDirectories: ['/tmp/a'],
    capabilities: ['screen.capture', 'secrets.use:demo'],
  });
  const next = policy.withAllowedDirectories(['/tmp/b']);
  assert.equal(next.assertScreenCapture(), true);
  next.assertSecret('demo');
  assert.equal(next.allowedDirectories[0], '/tmp/b');
});

test('withAllowedDirectories never re-adds exec or egress grants the parent lacks', () => {
  const bare = new Policy({
    class: 'trusted',
    principal: { id: 'scoped', kind: 'human' },
    allowedDirectories: ['/tmp/a'],
    capabilities: ['secrets.use:demo'],
  });
  const next = bare.withAllowedDirectories(['/tmp/b']);
  assert.throws(() => next.assertExec(), PolicyDeniedError);
  assert.throws(() => next.assertNetwork('restricted'), PolicyDeniedError);
  next.assertSecret('demo');
  const exec = new Policy({
    class: 'trusted',
    principal: { id: 'ops', kind: 'human' },
    capabilities: ['process.exec:trusted', 'network.egress:none'],
  });
  const execNext = exec.withAllowedDirectories(['/tmp/c']);
  execNext.assertExec();
  assert.throws(() => execNext.assertNetwork('restricted'), PolicyDeniedError);
});

test('screen.capture is trusted-only and must be explicitly granted', () => {
  assert.throws(
    () => Policy.sandboxed({ capabilities: ['screen.capture'] }),
    PolicyDeniedError,
  );
  const plainTrusted = Policy.trusted({ principal: { id: 'admin', kind: 'human' } });
  assert.throws(() => plainTrusted.assertScreenCapture(), PolicyDeniedError);
  const captureTrusted = Policy.trusted({
    principal: { id: 'screen-admin', kind: 'human' },
    capabilities: ['screen.capture'],
  });
  assert.equal(captureTrusted.assertScreenCapture(), true);
  const limited = Policy.trusted({
    principal: { id: 'screen-limited', kind: 'human' },
    capabilities: ['screen.capture'],
    rateLimits: { screenPerMinute: 1 },
    budgets: { captureFiles: 2, captureBytes: 100 },
  });
  assert.equal(limited.assertScreenCapture({ files: 0, bytes: 0 }), true);
  assert.throws(
    () => limited.assertScreenCapture({ files: 0, bytes: 0 }),
    (err) => err instanceof PolicyDeniedError && /screen capture rate limit/.test(err.message),
  );
  const diskLimited = Policy.trusted({
    principal: { id: 'screen-disk', kind: 'human' },
    capabilities: ['screen.capture'],
    budgets: { captureFiles: 1, captureBytes: 50 },
  });
  assert.throws(
    () => diskLimited.assertScreenCapture({ files: 1, bytes: 0 }),
    (err) => err instanceof PolicyDeniedError && /capture file budget/.test(err.message),
  );
  assert.throws(
    () => diskLimited.assertScreenCapture({ files: 0, bytes: 50 }),
    (err) => err instanceof PolicyDeniedError && /capture byte budget/.test(err.message),
  );
  assert.equal(parseCapability('screen.capture').kind, 'screen.capture');
});

test('screen.capture is rate limited when screenPerMinute is configured', () => {
  const policy = Policy.trusted({
    principal: { id: 'screen-admin', kind: 'human' },
    capabilities: ['screen.capture'],
    rateLimits: { screenPerMinute: 2 },
  });
  assert.equal(policy.assertScreenCapture(), true);
  assert.equal(policy.assertScreenCapture(), true);
  assert.throws(() => policy.assertScreenCapture(), PolicyDeniedError);
});
