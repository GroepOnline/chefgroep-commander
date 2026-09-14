import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const expectedSource = '2a1f05861e34a6b692ada9803fd4d93a0d207406';
const expectedBundle = 'e4167473cf6fca43ef2dcd95493637b3c9f51afbd6bf739cb706212c9dafc25c';
const expectedHead = '936b34506e3e863a6dff55aff5764bcb2193e66d';
const checkpoint =
  '/home/chef/.local/state/chefgroep-commander/retirement-checkpoints/aws-git-3774735-175276794';
const home = os.homedir();
const cfg = Object.fromEntries(
  fs
    .readFileSync(path.join(home, '.config/chefgroep-commander/env'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=');
      let v = l.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
        v = v.slice(1, -1);
      return [l.slice(0, i).trim(), v];
    })
);
const release = fs.realpathSync(path.join(home, '.local/share/chefgroep-commander/current'));
const manifest = JSON.parse(fs.readFileSync(path.join(release, 'release-manifest.json'), 'utf8'));
if (manifest.git_sha !== expectedSource) throw Error('release_source_mismatch');
const { HttpMcpClient } = await import(
  pathToFileURL(path.join(release, 'packages/mcp-compat/src/loopback-client.mjs'))
);
const deviceId = cfg.COMMANDER_DEVICE_ID;
if (deviceId !== 'dev_3f34e265afd9edd9a7abdbdef149b381') throw Error('device_identity_mismatch');
const sessionId = `m4-checkpoint-reconstruct-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const jobId = `job_m4checkpoint${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
const proofRoot = path.join(
  '/home/chef/.local/state/chefgroep-commander',
  'm4-disposable-checkpoint-proof',
  sessionId
);
const proofHash = crypto.createHash('sha256').update(proofRoot).digest('hex');
const receipt = {
  schema: 'commander-aws-checkpoint-cancel-reconstruct/v2',
  started_at: new Date().toISOString(),
  result: 'fail',
  release_source: manifest.git_sha,
  client: 'published-release-HttpMcpClient',
  device_id: deviceId,
  session_id: sessionId,
  job_id: jobId,
  checkpoint_bundle_sha256: expectedBundle,
  checkpoint_head: expectedHead,
  remote_write_executed: false,
  daemon_or_service_restart_executed: false,
  vendor_touched: false,
  existing_workload_touched: false,
};
const safe = (e) =>
  `${e?.name || 'Error'}:${String(e?.code || e?.message || 'failure')
    .replace(/[^A-Za-z0-9_:.-]/g, '_')
    .slice(0, 120)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let c1, c2, c3, c4, runPromise;
function client() {
  return new HttpMcpClient('http://127.0.0.1:18791/mcp', {
    token: cfg.COMMANDER_MCP_TOKEN,
    timeoutMs: 40000,
  });
}
function restoreScript(root, hold) {
  return `import hashlib,json,pathlib,subprocess,time,os,shutil,signal\np=pathlib.Path(${JSON.stringify(checkpoint)})\nr=pathlib.Path(${JSON.stringify(root)})\nm=json.loads((p/'manifest.json').read_text())\nassert hashlib.sha256((p/'local-work.bundle').read_bytes()).hexdigest()==${JSON.stringify(expectedBundle)}==m['bundle_sha256']\nr.mkdir(mode=0o700,parents=True,exist_ok=False)\nrestore=r/'restore.git'\nx=subprocess.run(['/usr/bin/git','clone','--bare','--no-hardlinks',str(p/'local-work.bundle'),str(restore)],capture_output=True,timeout=20)\nassert x.returncode==0\ny=subprocess.run(['/usr/bin/git','--git-dir='+str(restore),'rev-parse','refs/heads/'+m['branch']],capture_output=True,text=True,timeout=5)\nassert y.returncode==0 and y.stdout.strip()==${JSON.stringify(expectedHead)}==m['head']\nprint(json.dumps({'bundle_sha256':m['bundle_sha256'],'restored_head':y.stdout.strip(),'proof_root_sha256':${JSON.stringify(proofHash)},'phase':'restored'}),flush=True)\n(r/'verified-after-restore').write_text('ok')\n${hold ? 'time.sleep(25)' : "shutil.rmtree(r); print(json.dumps({'proof_root_sha256':" + JSON.stringify(proofHash) + ",'cleanup':'removed'}),flush=True)"}`;
}
async function tool(c, name, args) {
  return await c.call('tools/call', { name, arguments: args });
}
function lifecycle(x) {
  return x?.structuredContent?.job || x?.structuredContent || {};
}
function processGroupMembers(pgid) {
  const found = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const tail = fs
        .readFileSync(`/proc/${name}/stat`, 'utf8')
        .slice(fs.readFileSync(`/proc/${name}/stat`, 'utf8').lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      if (Number(tail[2]) === pgid) found.push(Number(name));
    } catch {}
  }
  return found;
}
try {
  c1 = client();
  await c1.initialize();
  runPromise = tool(c1, 'machine.run', {
    device_id: deviceId,
    session_id: sessionId,
    job_id: jobId,
    executable: '/usr/bin/python3',
    argv: ['-c', restoreScript(proofRoot, true)],
    wait: 'exit',
    timeout_ms: 30000,
    request_id: `m4-${sessionId}-cancel`,
  });
  c2 = client();
  await c2.initialize();
  let before = {};
  for (let i = 0; i < 25; i++) {
    try {
      before = lifecycle(
        await tool(c2, 'machine.job', {
          device_id: deviceId,
          session_id: sessionId,
          job_id: jobId,
          action: 'get',
        })
      );
      if (before.state === 'running') break;
    } catch {}
    await wait(100);
  }
  if (before.state !== 'running' || !Number.isInteger(before.pid) || before.pid < 1)
    throw Error('disposable_job_not_running');
  const marker = path.join(proofRoot, 'verified-after-restore');
  for (let i = 0; i < 50 && !fs.existsSync(marker); i++) await wait(100);
  if (!fs.existsSync(marker)) throw Error('restore_marker_missing_before_cancel');
  receipt.restore_before_cancel = {
    marker_after_verified_bundle_and_head: true,
    job_pid: before.pid,
    process_group_members_before: processGroupMembers(before.pid).length,
  };
  const cancelled = lifecycle(
    await tool(c2, 'machine.job', {
      device_id: deviceId,
      session_id: sessionId,
      job_id: jobId,
      action: 'cancel',
    })
  );
  receipt.cancel = {
    before_state: before.state,
    cancel_state: cancelled.state,
    cancel_signal: cancelled.signal || null,
    owner: cancelled.owner || null,
  };
  await runPromise.catch(() => null);
  c3 = client();
  await c3.initialize();
  const after = lifecycle(
    await tool(c3, 'machine.job', {
      device_id: deviceId,
      session_id: sessionId,
      job_id: jobId,
      action: 'get',
    })
  );
  receipt.reconnect = {
    fresh_client: true,
    post_cancel_state: after.state,
    post_cancel_signal: after.signal || null,
    job_identity_preserved: after.job_id === jobId,
  };
  if (!['cancelled', 'signaled'].includes(after.state))
    throw Error('cancel_terminal_state_unexpected');
  for (
    let i = 0;
    i < 30 && (fs.existsSync(`/proc/${before.pid}`) || processGroupMembers(before.pid).length);
    i++
  )
    await wait(100);
  receipt.cancel_cleanup = {
    job_pid_absent: !fs.existsSync(`/proc/${before.pid}`),
    owned_process_group_members_after: processGroupMembers(before.pid).length,
  };
  if (
    !receipt.cancel_cleanup.job_pid_absent ||
    receipt.cancel_cleanup.owned_process_group_members_after !== 0
  )
    throw Error('cancelled_job_or_descendants_remain');
  c4 = client();
  await c4.initialize();
  const reconstruct = lifecycle(
    await tool(c4, 'machine.run', {
      device_id: deviceId,
      session_id: `${sessionId}-reconstruct`,
      job_id: `${jobId.slice(0, -1)}r`,
      executable: '/usr/bin/python3',
      argv: ['-c', restoreScript(`${proofRoot}-reconstruct`, false)],
      wait: 'exit',
      timeout_ms: 30000,
      request_id: `m4-${sessionId}-reconstruct`,
    })
  );
  if (reconstruct.status !== 'exited' || reconstruct.exit_code !== 0)
    throw Error('reconstruct_failed');
  receipt.reconstruction = {
    new_independent_job: true,
    status: reconstruct.status,
    exit_code: reconstruct.exit_code,
  };
  receipt.recovery_boundary =
    'The immutable Git bundle and its recipe permit reconstruction into a new private directory. The cancelled live native job was not resumed or migrated. No commanderd/gateway daemon restart was executed; current source explicitly records native-owner restart jobs as lost and not reattachable.';
  receipt.result = 'pass';
} catch (e) {
  receipt.error = safe(e);
} finally {
  for (const c of [c1, c2, c3, c4])
    try {
      c?.close();
    } catch {}
  // Only the two test-owned private roots may remain after cancellation; remove them via direct normal-user filesystem cleanup.
  for (const p of [proofRoot, `${proofRoot}-reconstruct`])
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  receipt.cleanup = {
    owned_private_roots_removed: ![proofRoot, `${proofRoot}-reconstruct`].some(fs.existsSync),
  };
  receipt.finished_at = new Date().toISOString();
  console.log(JSON.stringify(receipt));
  if (!receipt.cleanup.owned_private_roots_removed && receipt.result === 'pass') {
    receipt.result = 'fail';
    receipt.error = 'owned_private_cleanup_failed';
  }
  process.exitCode = receipt.result === 'pass' ? 0 : 2;
}
