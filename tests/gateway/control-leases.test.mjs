import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { JobSupervisor } from '../../packages/jobs/src/supervisor.js';
import { Policy } from '../../packages/policy/src/index.js';

async function rpc(url, body, sid) {
  const headers = { 'Content-Type':'application/json', Accept:'application/json, text/event-stream' };
  if (sid) headers['Mcp-Session-Id'] = sid;
  const res = await fetch(url, { method:'POST', headers, body:JSON.stringify(body) });
  return { res, json:await res.json() };
}
async function init(url) {
  const r=await rpc(url,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'lease-test',version:'0'}}});
  return r.res.headers.get('mcp-session-id');
}
function call(name, deviceId, args, id=2) {
  return {jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{device_id:deviceId,...args}}};
}
function git(root, ...args) {
  const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
}
async function repo() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'commander-control-workspace-'));
  git(root,'init','-q'); git(root,'config','user.email','test@example.invalid'); git(root,'config','user.name','Commander Test');
  await fs.writeFile(path.join(root,'tracked.txt'),'one\n'); git(root,'add','tracked.txt'); git(root,'commit','-qm','initial');
  return root;
}

test('tools/list exposes finite lease and workspace controls', async () => {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'commander-control-tools-'));
  const gw=createGateway({deviceId:'dev-control-tools',cwd,allowedDirectories:[cwd]});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const listed=await rpc(url,{jsonrpc:'2.0',id:2,method:'tools/list',params:{}},sid);
    const names=listed.json.result.tools.map(t=>t.name);
    assert.ok(names.includes('machine.lease'));
    assert.ok(names.includes('machine.workspace'));
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('machine.lease serializes session ownership and supports renew/release', async () => {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'commander-session-lease-'));
  const deviceId='dev-session-lease';
  const policy=Policy.trusted({allowedDirectories:[cwd]});
  const supervisor=new JobSupervisor({device_id:deviceId,host:deviceId,policy,persistDir:null});
  supervisor.openSession({session_id:'ses-lease',cwd,owner:'test'});
  const job=supervisor.spawnSync({session_id:'ses-lease',executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],cwd});
  const gw=createGateway({deviceId,cwd,allowedDirectories:[cwd],taskPolicy:policy,taskSupervisor:supervisor});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const first=await rpc(url,call('machine.lease',deviceId,{action:'acquire',resource_type:'session',resource_id:'ses-lease',owner_id:'agent:a',ttl_ms:10000}),sid);
    const lease=first.json.result.structuredContent.lease;
    assert.equal(lease.owner_id,'agent:a');
    const conflict=await rpc(url,call('machine.lease',deviceId,{action:'acquire',resource_type:'session',resource_id:'ses-lease',owner_id:'agent:b'},3),sid);
    assert.equal(conflict.json.error.code,-32008);
    assert.equal(conflict.json.error.data.code,'LEASE_CONFLICT');
    const renewed=await rpc(url,call('machine.lease',deviceId,{action:'renew',resource_type:'session',resource_id:'ses-lease',owner_id:'agent:a',lease_id:lease.lease_id,ttl_ms:12000},4),sid);
    assert.equal(renewed.json.result.structuredContent.lease.revision,2);
    const released=await rpc(url,call('machine.lease',deviceId,{action:'release',resource_type:'session',resource_id:'ses-lease',owner_id:'agent:a',lease_id:lease.lease_id},5),sid);
    assert.equal(released.json.result.structuredContent.active,false);
    const after=await rpc(url,call('machine.lease',deviceId,{action:'get',resource_type:'session',resource_id:'ses-lease'},6),sid);
    assert.equal(after.json.result.structuredContent.lease,null);
    const jobLease=await rpc(url,call('machine.lease',deviceId,{action:'acquire',resource_type:'job',resource_id:job.job_id,owner_id:'agent:a'},7),sid);
    assert.equal(jobLease.json.result.structuredContent.resource_id,job.job_id);
    assert.equal(jobLease.json.result.structuredContent.lease.owner_id,'agent:a');
  } finally { supervisor.forgetLiveJobs({kill:true}); await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('machine.workspace claim blocks competing writer and assert detects git drift', async () => {
  const root=await repo();
  const deviceId='dev-workspace-control';
  const policy=Policy.trusted({allowedDirectories:[root]});
  const gw=createGateway({deviceId,cwd:root,allowedDirectories:[root],taskPolicy:policy});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const identified=await rpc(url,call('machine.workspace',deviceId,{action:'identify',root}),sid);
    const workspace=identified.json.result.structuredContent.workspace;
    assert.match(workspace.fingerprint,/^[0-9a-f]{64}$/);
    const claimed=await rpc(url,call('machine.workspace',deviceId,{action:'claim',root,owner_id:'agent:a',ttl_ms:10000},3),sid);
    const lease=claimed.json.result.structuredContent.lease;
    const conflict=await rpc(url,call('machine.workspace',deviceId,{action:'claim',root,owner_id:'agent:b'},4),sid);
    assert.equal(conflict.json.error.data.code,'LEASE_CONFLICT');
    const asserted=await rpc(url,call('machine.workspace',deviceId,{action:'assert',root,owner_id:'agent:a',lease_id:lease.lease_id,expected_fingerprint:workspace.fingerprint},5),sid);
    assert.equal(asserted.json.result.structuredContent.workspace.fingerprint,workspace.fingerprint);
    await fs.writeFile(path.join(root,'tracked.txt'),'two\n');
    const stale=await rpc(url,call('machine.workspace',deviceId,{action:'assert',root,owner_id:'agent:a',lease_id:lease.lease_id,expected_fingerprint:workspace.fingerprint},6),sid);
    assert.equal(stale.json.error.code,-32008);
    assert.equal(stale.json.error.data.code,'WORKSPACE_CHANGED');
    assert.match(stale.json.error.data.actual_fingerprint,/^[0-9a-f]{64}$/);
  } finally { await gw.close(); await fs.rm(root,{recursive:true,force:true}); }
});

test('machine.workspace enforces Commander filesystem policy before git inspection', async () => {
  const allowed=await repo();
  const outside=await repo();
  const deviceId='dev-workspace-policy';
  const policy=Policy.trusted({allowedDirectories:[allowed]});
  const gw=createGateway({deviceId,cwd:allowed,allowedDirectories:[allowed],taskPolicy:policy});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const denied=await rpc(url,call('machine.workspace',deviceId,{action:'identify',root:outside}),sid);
    assert.equal(denied.json.error.code,-32003);
    assert.equal(denied.json.error.data.code,'POLICY_DENIED');
  } finally { await gw.close(); await fs.rm(allowed,{recursive:true,force:true}); await fs.rm(outside,{recursive:true,force:true}); }
});

test('machine.workspace exposes transactional read/search/snapshot/patch/revert', async () => {
  const root=await repo();
  const snapshotDir=`${root}-snapshots`;
  const deviceId='dev-workspace-tx';
  const policy=Policy.trusted({allowedDirectories:[root]});
  const gw=createGateway({
    deviceId,cwd:root,allowedDirectories:[root],taskPolicy:policy,
    workspaceSnapshotDir:snapshotDir,
  });
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const claim=await rpc(url,call('machine.workspace',deviceId,{action:'claim',root,owner_id:'agent:a'},2),sid);
    const workspace=claim.json.result.structuredContent.workspace;
    const lease=claim.json.result.structuredContent.lease;
    const read=await rpc(url,call('machine.workspace',deviceId,{action:'read',root,path:'tracked.txt',max_bytes:64},3),sid);
    assert.equal(read.json.result.structuredContent.content,'one\n');
    const search=await rpc(url,call('machine.workspace',deviceId,{action:'search',root,query:'one'},4),sid);
    assert.equal(search.json.result.structuredContent.matches[0].path,'tracked.txt');
    const snap=await rpc(url,call('machine.workspace',deviceId,{
      action:'snapshot',root,owner_id:'agent:a',lease_id:lease.lease_id,
      expected_fingerprint:workspace.fingerprint,paths:['tracked.txt'],
    },5),sid);
    const snapshotId=snap.json.result.structuredContent.snapshot_id;
    assert.match(snapshotId,/^snap_[0-9a-f]{32}$/);
    const patched=await rpc(url,call('machine.workspace',deviceId,{
      action:'patch',root,owner_id:'agent:a',lease_id:lease.lease_id,
      expected_fingerprint:workspace.fingerprint,path:'tracked.txt',old_string:'one',new_string:'two',
    },6),sid);
    const nextFingerprint=patched.json.result.structuredContent.workspace.fingerprint;
    assert.equal(await fs.readFile(path.join(root,'tracked.txt'),'utf8'),'two\n');
    const stale=await rpc(url,call('machine.workspace',deviceId,{
      action:'patch',root,owner_id:'agent:a',lease_id:lease.lease_id,
      expected_fingerprint:workspace.fingerprint,path:'tracked.txt',old_string:'two',new_string:'three',
    },7),sid);
    assert.equal(stale.json.error.data.code,'WORKSPACE_CHANGED');
    const reverted=await rpc(url,call('machine.workspace',deviceId,{
      action:'revert',root,owner_id:'agent:a',lease_id:lease.lease_id,
      expected_fingerprint:nextFingerprint,snapshot_id:snapshotId,
    },8),sid);
    assert.equal(reverted.json.result.structuredContent.mutation.files_changed[0].path,'tracked.txt');
    assert.equal(await fs.readFile(path.join(root,'tracked.txt'),'utf8'),'one\n');
  } finally {
    await gw.close();
    await fs.rm(root,{recursive:true,force:true});
    await fs.rm(snapshotDir,{recursive:true,force:true});
  }
});

test('gateway close() compacts control-leases.json.wal into control-leases.json', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-lease-compact-'));
  const persistDir = path.join(cwd, 'state');
  const deviceId = 'dev-lease-compact';
  const policy = Policy.trusted({ allowedDirectories: [cwd] });
  const supervisor = new JobSupervisor({ device_id: deviceId, host: deviceId, policy, persistDir: null });
  supervisor.openSession({ session_id: 'ses-compact', cwd, owner: 'test' });
  const gw = createGateway({ deviceId, cwd, allowedDirectories: [cwd], persistDir, taskPolicy: policy, taskSupervisor: supervisor });
  const { url } = await gw.listen();
  try {
    const sid = await init(url);
    const acq = await rpc(url, call('machine.lease', deviceId, {
      action: 'acquire', resource_type: 'session', resource_id: 'ses-compact', owner_id: 'agent:a', ttl_ms: 30_000,
    }), sid);
    assert.equal(acq.json.result.structuredContent.active, true);
    const snapPath = path.join(persistDir, 'control-leases.json');
    const walPath = `${snapPath}.wal`;
    await fs.access(walPath);
    await gw.close();
    await assert.rejects(() => fs.access(walPath), { code: 'ENOENT' });
    const snapshot = JSON.parse(await fs.readFile(snapPath, 'utf8'));
    assert.equal(snapshot.schema, 'commander.leases.v1');
    assert.equal(snapshot.leases.length, 1);
    assert.equal(snapshot.leases[0].resource_id, 'session:ses-compact');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
