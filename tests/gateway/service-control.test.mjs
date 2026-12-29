import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';
import { ServiceControlError, SystemdServiceController } from '../../packages/gateway/src/service-control.mjs';
import { createGateway } from '../../packages/gateway/src/server.mjs';

async function fakeSystemctl({ delayMs = 0, exitCode = 0, stdoutBytes = 0, killSignal = null } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'commander-systemctl-'));
  await fsp.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  const log = path.join(dir, 'calls.jsonl');
  const bin = path.join(dir, 'systemctl.cjs');
  await fsp.writeFile(bin, `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
const delayMs=${Number(delayMs)};
const exitCode=${Number(exitCode)};
const stdoutBytes=${Number(stdoutBytes)};
const killSignal=${JSON.stringify(killSignal)};
function finish() {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args,secret:process.env.CHEF_FAKE_SERVICE_TOKEN||null})+'\\n');
  if (killSignal) {
    process.kill(process.pid, killSignal);
    return;
  }
  if (stdoutBytes > 0) {
    process.stdout.write('x'.repeat(stdoutBytes));
  } else if (args.includes('show')) {
    process.stdout.write('Id=demo.service\\nLoadState=loaded\\nActiveState=active\\nSubState=running\\nUnitFileState=enabled\\n');
  }
  if (exitCode !== 0) process.exit(exitCode);
}
if (delayMs > 0) {
  setTimeout(finish, delayMs);
} else {
  finish();
}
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
    () => ctl.execute({action:'restart',scope:'user',unit:'demo.service',apply:true}),
    PolicyDeniedError,
  );
  const trustedCtl=new SystemdServiceController({policy:trusted(),systemctlPath:'/definitely/not/systemctl'});
  await assert.rejects(
    () => trustedCtl.execute({action:'restart',scope:'user',unit:'../demo.service',apply:true}),
    (err)=>err instanceof ServiceControlError && err.code==='SERVICE_INVALID',
  );
});

test('service control maps timeout, non-zero exit, signal, spawn, and maxBuffer errors', async () => {
  const slowFake = await fakeSystemctl({ delayMs: 2_000 });
  const failingFake = await fakeSystemctl({ exitCode: 3 });
  const signalFake = await fakeSystemctl({ killSignal: 'SIGTERM' });
  const noisyFake = await fakeSystemctl({ stdoutBytes: 80 * 1024 });
  try {
    const timeoutCtl = new SystemdServiceController({
      policy: trusted(),
      systemctlPath: slowFake.bin,
      timeoutMs: 80,
    });
    await assert.rejects(
      () => timeoutCtl.execute({ action: 'status', scope: 'user', unit: 'demo.service' }),
      (err) => err instanceof ServiceControlError && err.code === 'SERVICE_TIMEOUT',
    );

    const failCtl = new SystemdServiceController({ policy: trusted(), systemctlPath: failingFake.bin });
    await assert.rejects(
      () => failCtl.execute({ action: 'status', scope: 'user', unit: 'demo.service' }),
      (err) => err instanceof ServiceControlError && err.code === 'SERVICE_COMMAND_FAILED' && err.details.exit_code === 3,
    );

    const signalCtl = new SystemdServiceController({ policy: trusted(), systemctlPath: signalFake.bin });
    await assert.rejects(
      () => signalCtl.execute({ action: 'status', scope: 'user', unit: 'demo.service' }),
      (err) => err instanceof ServiceControlError
        && err.code === 'SERVICE_COMMAND_FAILED'
        && err.details.exit_code === null,
    );

    const missingCtl = new SystemdServiceController({ policy: trusted(), systemctlPath: '/definitely/not/systemctl' });
    await assert.rejects(
      () => missingCtl.execute({ action: 'status', scope: 'user', unit: 'demo.service' }),
      (err) => err instanceof ServiceControlError && err.code === 'SERVICE_SPAWN_FAILED',
    );

    const maxBufCtl = new SystemdServiceController({ policy: trusted(), systemctlPath: noisyFake.bin });
    await assert.rejects(
      () => maxBufCtl.execute({ action: 'status', scope: 'user', unit: 'demo.service' }),
      (err) => err instanceof ServiceControlError && err.code === 'SERVICE_SPAWN_FAILED',
    );
  } finally {
    await fsp.rm(slowFake.dir, { recursive: true, force: true });
    await fsp.rm(failingFake.dir, { recursive: true, force: true });
    await fsp.rm(signalFake.dir, { recursive: true, force: true });
    await fsp.rm(noisyFake.dir, { recursive: true, force: true });
  }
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

test('machine.service yields event loop so concurrent /healthz probes complete before slow systemctl exits', async () => {
  const fake = await fakeSystemctl({ delayMs: 350 });
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), 'commander-service-concurrent-'));
  const trustedPolicy = Policy.trusted({ allowedDirectories: [cwd], capabilities: ['system.service:*'] });
  const gw = createGateway({
    deviceId: 'dev-service-concurrent',
    cwd,
    allowedDirectories: [cwd],
    taskPolicy: trustedPolicy,
    systemctlPath: fake.bin,
  });
  const listen = await gw.listen();
  try {
    const sid = await init(listen.url);
    let serviceDoneAt = 0;
    const servicePromise = rpc(
      listen.url,
      serviceCall('dev-service-concurrent', { action: 'status', scope: 'user', unit: 'demo.service' }, 10),
      sid,
    ).then((res) => {
      serviceDoneAt = Date.now();
      return res;
    });

    // Give the RPC a brief head start so systemctl is actively sleeping when /healthz fires.
    await new Promise((resolve) => setTimeout(resolve, 40));

    const healthResponses = await Promise.all([
      fetch(listen.healthUrl),
      fetch(listen.healthUrl),
    ]);
    const healthDoneAt = Date.now();
    for (const res of healthResponses) {
      assert.equal(res.status, 200);
      await res.text();
    }
    assert.equal(serviceDoneAt, 0, 'concurrent /healthz probes should complete before slow systemctl exits');

    const serviceResult = await servicePromise;
    assert.equal(serviceResult.json.result.structuredContent.observed.active_state, 'active');
    assert.ok(healthDoneAt < serviceDoneAt, `expected healthz (${healthDoneAt}) to finish before systemctl (${serviceDoneAt})`);
  } finally {
    await gw.close();
    await fsp.rm(cwd, { recursive: true, force: true });
    await fsp.rm(fake.dir, { recursive: true, force: true });
  }
});
