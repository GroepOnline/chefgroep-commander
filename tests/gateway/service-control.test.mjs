import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';
import { ServiceControlError, SystemdServiceController } from '../../packages/gateway/src/service-control.mjs';
import { createGateway } from '../../packages/gateway/src/server.mjs';

async function fakeSystemctl() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'commander-systemctl-'));
  await fsp.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  const log = path.join(dir, 'calls.jsonl');
  const bin = path.join(dir, 'systemctl.cjs');
  await fsp.writeFile(bin, `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args,secret:process.env.CHEF_FAKE_SERVICE_TOKEN||null})+'\\n');
if(args.includes('show')) process.stdout.write('Id=demo.service\\nLoadState=loaded\\nActiveState=active\\nSubState=running\\nUnitFileState=enabled\\n');
`, { mode: 0o700 });
  return { dir, log, bin };
}

function trusted() {
  return Policy.trusted({ principal:{id:'service-test',kind:'test'}, capabilities:['system.service:*'] });
}

function calls(log) {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}
test('service status is typed, user-scoped and does not inherit unrelated secrets', async () => {
  const fake=await fakeSystemctl();
  process.env.CHEF_FAKE_SERVICE_TOKEN='must-not-leak';
  try {
    const ctl=new SystemdServiceController({policy:trusted(),systemctlPath:fake.bin});
    const result=await ctl.execute({action:'status',scope:'user',unit:'demo.service'});
    assert.equal(result.observed.active_state,'active');
    const seen=calls(fake.log);
    assert.deepEqual(seen[0].args.slice(0,3),['--user','show','demo.service']);
    assert.equal(seen[0].secret,null);
  } finally { delete process.env.CHEF_FAKE_SERVICE_TOKEN; await fsp.rm(fake.dir,{recursive:true,force:true}); }
});

test('service mutation plans by default and applies only when explicit', async () => {
  const fake=await fakeSystemctl();
  try {
    const ctl=new SystemdServiceController({policy:trusted(),systemctlPath:fake.bin});
    const plan=await ctl.execute({action:'restart',scope:'user',unit:'demo.service'});
    assert.equal(plan.planned,true);
    assert.equal(calls(fake.log).some(c=>c.args.includes('restart')),false);
    const applied=await ctl.execute({action:'restart',scope:'user',unit:'demo.service',apply:true});
    assert.equal(applied.applied,true);
    assert.ok(calls(fake.log).some(c=>c.args.join(' ')==='--user restart demo.service'));
  } finally { await fsp.rm(fake.dir,{recursive:true,force:true}); }
});
test('system scope is native systemctl without --user', async () => {
  const fake=await fakeSystemctl();
  try {
    const ctl=new SystemdServiceController({policy:trusted(),systemctlPath:fake.bin});
    await ctl.execute({action:'start',scope:'system',unit:'demo.service',apply:true});
    assert.ok(calls(fake.log).some(c=>c.args.join(' ')==='start demo.service'));
  } finally { await fsp.rm(fake.dir,{recursive:true,force:true}); }
});

test('service control is capability gated before spawning and validates unit names', async () => {
  const sandboxed=Policy.forMcp({allowedDirectories:[]});
  const ctl=new SystemdServiceController({policy:sandboxed,systemctlPath:'/definitely/not/systemctl'});
  await assert.rejects(
    async () => ctl.execute({action:'restart',scope:'user',unit:'demo.service',apply:true}),
    PolicyDeniedError,
  );
  const trustedCtl=new SystemdServiceController({policy:trusted(),systemctlPath:'/definitely/not/systemctl'});
  await assert.rejects(
    async () => trustedCtl.execute({action:'restart',scope:'user',unit:'../demo.service',apply:true}),
    (err)=>err instanceof ServiceControlError && err.code==='SERVICE_INVALID',
  );
});

async function rpc(url, body, sid) {
  const headers={ 'Content-Type':'application/json', Accept:'application/json, text/event-stream' };
  if(sid) headers['Mcp-Session-Id']=sid;
  const res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  return {res,json:await res.json()};
}
async function init(url) {
  const r=await rpc(url,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'service-gw-test',version:'0'}}});
  return r.res.headers.get('mcp-session-id');
}
function serviceCall(deviceId,args,id=2) {
  return {jsonrpc:'2.0',id,method:'tools/call',params:{name:'machine.service',arguments:{device_id:deviceId,...args}}};
}

test('machine.service keeps default gateway denied and trusted gateway plan-before-apply', async () => {
  const fake=await fakeSystemctl();
  const cwd=await fsp.mkdtemp(path.join(os.tmpdir(),'commander-service-gw-'));
  const deniedGw=createGateway({deviceId:'dev-service-denied',cwd,allowedDirectories:[cwd],systemctlPath:fake.bin});
  const trustedPolicy=Policy.trusted({allowedDirectories:[cwd],capabilities:['system.service:*']});
  const trustedGw=createGateway({deviceId:'dev-service-trusted',cwd,allowedDirectories:[cwd],taskPolicy:trustedPolicy,systemctlPath:fake.bin});
  const deniedListen=await deniedGw.listen();
  const trustedListen=await trustedGw.listen();
  try {
    const deniedSid=await init(deniedListen.url);
    const denied=await rpc(deniedListen.url,serviceCall('dev-service-denied',{action:'status',scope:'user',unit:'demo.service'}),deniedSid);
    assert.equal(denied.json.error.code,-32003);
    const sid=await init(trustedListen.url);
    const plan=await rpc(trustedListen.url,serviceCall('dev-service-trusted',{action:'restart',scope:'user',unit:'demo.service'},3),sid);
    assert.equal(plan.json.result.structuredContent.planned,true);
    assert.equal(calls(fake.log).some(c=>c.args.includes('restart')),false);
    const applied=await rpc(trustedListen.url,serviceCall('dev-service-trusted',{action:'restart',scope:'user',unit:'demo.service',apply:true},4),sid);
    assert.equal(applied.json.result.structuredContent.applied,true);
    assert.ok(calls(fake.log).some(c=>c.args.join(' ')==='--user restart demo.service'));
    const listed=await rpc(trustedListen.url,{jsonrpc:'2.0',id:5,method:'tools/list',params:{}},sid);
    assert.ok(listed.json.result.tools.some(tool=>tool.name==='machine.service'));
  } finally {
    await deniedGw.close();
    await trustedGw.close();
    await fsp.rm(cwd,{recursive:true,force:true});
    await fsp.rm(fake.dir,{recursive:true,force:true});
  }
});
