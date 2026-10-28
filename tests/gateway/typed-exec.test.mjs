// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function rpc(url, body, sid) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sid) headers['Mcp-Session-Id'] = sid;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { res, json: await res.json() };
}
async function init(url) {
  const r = await rpc(url, { jsonrpc:'2.0', id:1, method:'initialize', params:{ protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'typed-test',version:'0'} } });
  return r.res.headers.get('mcp-session-id');
}
function call(deviceId, args, id=2) {
  return { jsonrpc:'2.0', id, method:'tools/call', params:{ name:'machine.run', arguments:{ device_id:deviceId, session_id:'typed-session', ...args } } };
}

test('typed executable preserves argv literally without shell expansion', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-typed-'));
  const gw = createGateway({ deviceId:'dev-typed', cwd, allowedDirectories:[cwd] });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const literal = '*.txt;$HOME $(echo nope)';
    const r = await rpc(url, call('dev-typed', {
      execution_mode:'exec', executable:process.execPath,
      argv:['-e', 'process.stdout.write(process.argv[1])', literal],
    }), sid);
    assert.equal(r.json.result.structuredContent.stdout, literal);
    assert.equal(r.json.result._meta.execution_mode, 'argv');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('typed exec supports explicit env overlay and stdin', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-typed-stdin-'));
  const gw = createGateway({ deviceId:'dev-typed-stdin', cwd, allowedDirectories:[cwd] });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const script = "process.stdin.setEncoding('utf8');let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(process.env.CHEF_TYPED_SAFE+':'+d))";
    const r = await rpc(url, call('dev-typed-stdin', {
      executable:process.execPath, argv:['-e', script], stdin:'hello', env_overlay:{CHEF_TYPED_SAFE:'yes'},
    }), sid);
    assert.equal(r.json.result.structuredContent.stdout, 'yes:hello');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('explicit v2 raw shell is denied without process.shell capability', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-deny-'));
  const gw = createGateway({ deviceId:'dev-shell-deny', cwd, allowedDirectories:[cwd] });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const r = await rpc(url, call('dev-shell-deny', { execution_mode:'shell', command:'printf denied' }), sid);
    assert.equal(r.json.error.data.code, 'POLICY_DENIED');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('explicit v2 raw shell works only with process.shell capability', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-allow-'));
  const policy = Policy.sandboxed({ allowedDirectories:[cwd], capabilities:['process.shell'] });
  const gw = createGateway({ deviceId:'dev-shell-allow', cwd, allowedDirectories:[cwd], taskPolicy:policy });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const r = await rpc(url, call('dev-shell-allow', { execution_mode:'shell', command:'printf allowed' }), sid);
    assert.equal(r.json.result.structuredContent.stdout, 'allowed');
    assert.equal(r.json.result._meta.execution_mode, 'raw_shell');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('legacy shell command is denied when the caller lacks process.shell', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-legacy-deny-'));
  const gw = createGateway({ deviceId:'dev-legacy-deny', cwd, allowedDirectories:[cwd] });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const r = await rpc(url, call('dev-legacy-deny', { command:'printf denied' }), sid);
    assert.equal(r.json.error?.data?.code, 'POLICY_DENIED');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('legacy shell compatibility requires an explicit process.shell capability', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-legacy-'));
  const policy = Policy.sandboxed({ allowedDirectories:[cwd], capabilities:['process.shell'], budgets:{stepCount:1} });
  const gw = createGateway({ deviceId:'dev-shell-legacy', cwd, allowedDirectories:[cwd], taskPolicy:policy });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const r = await rpc(url, call('dev-shell-legacy', { command:'printf legacy' }), sid);
    assert.equal(r.json.result.structuredContent.stdout, 'legacy');
    assert.equal(r.json.result._meta.execution_mode, 'legacy_shell');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});
