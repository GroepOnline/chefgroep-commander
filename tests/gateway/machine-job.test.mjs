import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
  const r = await rpc(url,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'job-test',version:'0'}}});
  return r.res.headers.get('mcp-session-id');
}
function call(deviceId, args, id=2) {
  return {jsonrpc:'2.0',id,method:'tools/call',params:{name:'machine.job',arguments:{device_id:deviceId,...args}}};
}

test('machine.job get/list/input/cancel controls one Node-owned job lifecycle', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'commander-job-control-'));
  const deviceId='dev-job-control';
  const policy=Policy.trusted({allowedDirectories:[cwd]});
  const supervisor=new JobSupervisor({device_id:deviceId,host:deviceId,policy,persistDir:null});
  supervisor.openSession({session_id:'ses-job',cwd,owner:'test'});
  const job=supervisor.spawnSync({
    session_id:'ses-job',
    executable:process.execPath,
    args:['-e',"process.stdin.setEncoding('utf8');process.stdin.on('data',d=>process.stdout.write('got:'+d));setInterval(()=>{},1000)"],
    cwd,
  });
  const gw=createGateway({deviceId,cwd,allowedDirectories:[cwd],taskPolicy:policy,taskSupervisor:supervisor});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const got=await rpc(url,call(deviceId,{action:'get',session_id:'ses-job',job_id:job.job_id}),sid);
    assert.equal(got.json.result.structuredContent.state,'running');
    assert.equal(got.json.result.structuredContent.job_id,job.job_id);

    const listed=await rpc(url,call(deviceId,{action:'list',session_id:'ses-job'}),sid);
    assert.equal(listed.json.result.structuredContent.jobs.length,1);

    const input=await rpc(url,call(deviceId,{action:'input',session_id:'ses-job',job_id:job.job_id,input:'hello'}),sid);
    assert.equal(input.json.result.structuredContent.state,'running');
    const stdoutDeadline=Date.now()+1000;
    let afterInput;
    do {
      afterInput=await rpc(url,call(deviceId,{action:'get',session_id:'ses-job',job_id:job.job_id},4),sid);
      if (afterInput.json.result.structuredContent.stdout_cursor > 0) break;
      await new Promise(r=>setTimeout(r,25));
    } while (Date.now()<stdoutDeadline);
    assert.ok(afterInput.json.result.structuredContent.stdout_cursor > 0);

    const cancelled=await rpc(url,call(deviceId,{action:'cancel',session_id:'ses-job',job_id:job.job_id},5),sid);
    assert.equal(cancelled.json.result.structuredContent.state,'cancelled');
    await new Promise(r=>setTimeout(r,50));
    const afterCancel=await rpc(url,call(deviceId,{action:'get',session_id:'ses-job',job_id:job.job_id},6),sid);
    assert.equal(afterCancel.json.result.structuredContent.state,'cancelled');
  } finally {
    supervisor.forgetLiveJobs({kill:true});
    await gw.close();
    await fs.rm(cwd,{recursive:true,force:true});
  }
});

test('machine.job uses native runtime records and snapshots when commanderd owns jobs', async () => {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'commander-job-native-'));
  const deviceId='dev-job-native';
  const snapshot={device_id:deviceId,session_id:'ses-native',job_id:'job-native',pid:123,pgid:123,state:'running',exit_code:null,signal:null,stdout:'',stderr:'',stdout_cursor:4,stderr_cursor:0};
  const nativeRunClient={
    runtime:async()=>({jobs:[{job_id:'job-native',session_id:'ses-native',pid:123,pgid:123,state:'running',exit_code:null,signal:null,runtime_owner:'commanderd',reason:null,updated_at_ms:1000}]}),
    snapshot:async()=>snapshot,
    writeStdin:async(_job,input)=>({...snapshot,stdout_cursor:input.length}),
    cancel:async()=>({...snapshot,state:'cancelled'}),
  };
  const gw=createGateway({deviceId,cwd,allowedDirectories:[cwd],nativeRunClient});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const listed=await rpc(url,call(deviceId,{action:'list',session_id:'ses-native'}),sid);
    assert.equal(listed.json.result.structuredContent.jobs[0].owner,'commanderd');
    const got=await rpc(url,call(deviceId,{action:'get',job_id:'job-native'}),sid);
    assert.equal(got.json.result.structuredContent.stdout_cursor,4);
    const cancelled=await rpc(url,call(deviceId,{action:'cancel',job_id:'job-native'},4),sid);
    assert.equal(cancelled.json.result.structuredContent.state,'cancelled');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('machine.job fails closed for unknown job ids', async () => {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'commander-job-unknown-'));
  const gw=createGateway({deviceId:'dev-job-unknown',cwd,allowedDirectories:[cwd]});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const r=await rpc(url,call('dev-job-unknown',{action:'get',job_id:'job-missing'}),sid);
    assert.equal(r.json.error.data.code,'UNKNOWN_JOB');
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});

test('machine.job get requests metadata-only native snapshots', async () => {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'commander-job-native-meta-'));
  const deviceId='dev-job-native-meta';
  const snapshotCalls=[];
  const nativeRunClient={
    runtime:async()=>({jobs:[]}),
    snapshot:async(jobId,options)=>{
      snapshotCalls.push({jobId,options});
      return {
        device_id:deviceId,
        session_id:'ses-native',
        job_id:jobId,
        pid:456,
        pgid:456,
        state:'running',
        exit_code:null,
        signal:null,
        stdout:'',
        stderr:'',
        stdout_cursor:1024,
        stderr_cursor:16,
      };
    },
    writeStdin:async()=>{throw new Error('unexpected writeStdin');},
    cancel:async()=>{throw new Error('unexpected cancel');},
  };
  const gw=createGateway({deviceId,cwd,allowedDirectories:[cwd],nativeRunClient});
  const {url}=await gw.listen();
  try {
    const sid=await init(url);
    const got=await rpc(url,call(deviceId,{action:'get',job_id:'job-meta'}),sid);
    assert.equal(got.json.result.structuredContent.state,'running');
    assert.equal(got.json.result.structuredContent.stdout_cursor,1024);
    assert.equal(got.json.result.structuredContent.stderr_cursor,16);
    assert.deepEqual(snapshotCalls,[{jobId:'job-meta',options:{includeOutput:false}}]);
  } finally { await gw.close(); await fs.rm(cwd,{recursive:true,force:true}); }
});
