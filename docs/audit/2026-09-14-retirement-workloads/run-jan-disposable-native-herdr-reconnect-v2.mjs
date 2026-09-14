import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const SOURCE = '2a1f05861e34a6b692ada9803fd4d93a0d207406';
const ARTIFACT = '7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213';
const COMMANDER_SHA = '56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084';
const HERDR = '/home/linuxbrew/.linuxbrew/Cellar/groeponline-herdr/0.8.6/bin/herdr';
const RELEASE = `/home/jan/.local/share/chefgroep-commander/releases/${SOURCE}`;
const manifest = JSON.parse(await fs.readFile(`${RELEASE}/release-manifest.json`, 'utf8'));
assert.equal(manifest.git_sha, SOURCE);
assert.equal(
  crypto
    .createHash('sha256')
    .update(await fs.readFile(`${RELEASE}/bin/commanderd`))
    .digest('hex'),
  COMMANDER_SHA
);
const { createGateway } = await import(pathToFileURL(`${RELEASE}/packages/gateway/src/server.mjs`));
const { HttpMcpClient } = await import(
  pathToFileURL(`${RELEASE}/packages/mcp-compat/src/loopback-client.mjs`)
);
const receipt = {
  schema: 'commander-disposable-native-herdr-reconnect/v2',
  started_at: new Date().toISOString(),
  result: 'fail',
  release: {
    source_sha: SOURCE,
    artifact_digest: ARTIFACT,
    artifact_digest_basis: 'established_v0.2.3_fleet_baseline_not_rehashed_in_this_disposable_test',
    commanderd_sha256: COMMANDER_SHA,
    manifest_git_sha: manifest.git_sha,
  },
  execution_mode: 'native',
  herdr: {
    path: HERDR,
    sha256: crypto
      .createHash('sha256')
      .update(await fs.readFile(HERDR))
      .digest('hex'),
  },
  production_service_mutated: false,
  jan_live_socket_touched: false,
  vendor_mutated: false,
  events: [],
};
let root, externalHerdr, gateway, client;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (e) =>
  `${e?.name || 'Error'}:${String(e?.message || 'failure')
    .replace(/[^A-Za-z0-9_:.-]/g, '_')
    .slice(0, 120)}`;
async function ident(pid) {
  const s = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
  const x = s
    .slice(s.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  return {
    pid,
    start_ticks: Number(x[19]),
    ppid: Number(x[1]),
    pgid: Number(x[2]),
    session: Number(x[3]),
    state: x[0],
  };
}
function stable(i) {
  return { pid: i.pid, start_ticks: i.start_ticks, pgid: i.pgid, session: i.session };
}
async function maybeIdent(pid) {
  try {
    return await ident(pid);
  } catch {
    return null;
  }
}
async function commanderds() {
  const out = [];
  for (const e of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const i = await ident(Number(e));
      if (i.ppid !== process.pid) continue;
      if ((await fs.readlink(`/proc/${i.pid}/exe`)) === `${RELEASE}/bin/commanderd`) out.push(i);
    } catch {}
  }
  return out;
}
async function awaitGone(expected) {
  const until = Date.now() + 4000;
  for (;;) {
    const now = await maybeIdent(expected.pid);
    if (!now || now.start_ticks !== expected.start_ticks) return true;
    if (Date.now() > until) throw Error('native_supervisor_not_gone');
    await wait(25);
  }
}
async function ptmx(pid) {
  let n = 0;
  for (const fd of await fs.readdir(`/proc/${pid}/fd`)) {
    try {
      if ((await fs.readlink(`/proc/${pid}/fd/${fd}`)).includes('ptmx')) n++;
    } catch {}
  }
  return n;
}
function env(sock, config) {
  return {
    PATH: '/usr/bin:/bin',
    HOME: '/home/jan',
    USER: 'jan',
    LOGNAME: 'jan',
    SHELL: '/bin/sh',
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_STATE_HOME: path.join(root, 'state'),
    XDG_RUNTIME_DIR: path.dirname(sock),
    XDG_DATA_HOME: path.join(root, 'data'),
    XDG_CACHE_HOME: path.join(root, 'cache'),
    HERDR_CONFIG_PATH: config,
    HERDR_SOCKET_PATH: sock,
    HERDR_SESSION: 'm4-native-disposable',
  };
}
async function cli(e, args) {
  return await new Promise((resolve, reject) => {
    const p = spawn(HERDR, args, {
      cwd: path.join(root, 'workspace'),
      env: e,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '',
      err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.once('error', reject);
    p.once('close', (c) =>
      c === 0 ? resolve(out) : reject(Error(`private_cli_${args[0]}_${c}_${err.slice(0, 80)}`))
    );
  });
}
async function mark(e, pane, name) {
  const file = path.join(root, name);
  await cli(e, [
    'pane',
    'run',
    pane,
    `printf '%s:%s' "$fish_pid" "$M4_NATIVE_MARKER" > ${JSON.stringify(file)}`,
  ]);
  const deadline = Date.now() + 2000;
  while (true) {
    try {
      const [pid, value] = (await fs.readFile(file, 'utf8')).split(':');
      assert.equal(value, 'native-synthetic');
      return await ident(Number(pid));
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await wait(25);
    }
  }
}
async function startGateway() {
  gateway = createGateway({
    deviceId: 'dev_m4_native_herdr',
    cwd: path.join(root, 'workspace'),
    host: '127.0.0.1',
    port: 0,
    allowedDirectories: [path.join(root, 'workspace')],
    persistDir: path.join(root, 'commander-state'),
    nativeCommanderdPath: `${RELEASE}/bin/commanderd`,
  });
  const { url } = await gateway.listen();
  const health = await (await fetch(url.replace('/mcp', '/healthz'))).json();
  assert.equal(health.runtime.execution_mode, 'native');
  assert.equal(health.runtime.native.available, true);
  client = new HttpMcpClient(url, { timeoutMs: 12000 });
  await client.initialize();
  return { health };
}
async function snapshot(e, tag) {
  const code = `const{spawnSync}=require('node:child_process');const r=spawnSync(process.env.M4_HERDR,['api','snapshot'],{env:process.env,encoding:'utf8',timeout:3000,maxBuffer:1048576});if(r.error||r.status!==0)process.exit(23);process.stdout.write('{"snapshot":"ok"}')`;
  const r = await client.call('tools/call', {
    name: 'machine.run',
    arguments: {
      device_id: 'dev_m4_native_herdr',
      session_id: 'm4-native-herdr',
      executable: process.execPath,
      argv: ['-e', code],
      wait: 'exit',
      timeout_ms: 8000,
      request_id: tag,
      env_overlay: { ...e, M4_HERDR: HERDR },
    },
  });
  const s = r.structuredContent;
  assert.equal(s.status, 'exited');
  assert.equal(s.exit_code, 0);
  assert.equal(s.stdout, '{"snapshot":"ok"}');
  assert.equal(s.stderr, '');
  return {
    status: s.status,
    exit_code: s.exit_code,
    job_id_pattern: /^job_[0-9a-f]{32}$/.test(s.job_id),
    stdout_sha256: crypto.createHash('sha256').update(s.stdout).digest('hex'),
  };
}
try {
  root = await fs.mkdtemp('/tmp/commander-m4-native-herdr-');
  await fs.chmod(root, 0o700);
  for (const d of [
    'config/herdr',
    'state',
    'runtime',
    'data',
    'cache',
    'workspace',
    'commander-state',
  ])
    await fs.mkdir(path.join(root, d), { recursive: true, mode: 0o700 });
  const config = path.join(root, 'config/herdr/config.toml'),
    sock = path.join(root, 'runtime/herdr.sock');
  await fs.writeFile(
    config,
    'onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n[terminal]\ndefault_shell = "/bin/sh"\nshell_mode = "non_login"\n[session]\nresume_agents_on_restore = false\n[experimental]\npane_history = false\n',
    { mode: 0o600 }
  );
  const e = env(sock, config);
  externalHerdr = spawn(HERDR, ['server'], {
    cwd: path.join(root, 'workspace'),
    env: e,
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
  });
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      assert.ok((await fs.lstat(sock)).isSocket());
      break;
    } catch {
      if (Date.now() > deadline) throw Error('private_socket_timeout');
      await wait(30);
    }
  }
  for (let n = 0; n < 5; n++)
    JSON.parse(
      await cli(e, [
        'workspace',
        'create',
        '--cwd',
        path.join(root, 'workspace'),
        '--label',
        `m4-native-${n}`,
        '--',
        '/usr/bin/fish',
      ])
    );
  const listed = JSON.parse(await cli(e, ['pane', 'list']));
  const panes = (listed.result?.panes || listed.panes || listed.result || listed).slice(0, 5);
  assert.equal(panes.length, 5);
  assert.ok(panes.every((p) => p?.pane_id));
  for (let n = 0; n < 5; n++)
    await cli(e, [
      'pane',
      'run',
      panes[n].pane_id,
      `set -gx M4_NATIVE_MARKER native-synthetic; printf '%s:%s' "$fish_pid" "$M4_NATIVE_MARKER" > ${JSON.stringify(path.join(root, `seed-${n}`))}`,
    ]);
  const serverBefore = await ident(externalHerdr.pid),
    ptmxBefore = await ptmx(externalHerdr.pid),
    shellBefore = [];
  for (let n = 0; n < 5; n++) shellBefore.push(await mark(e, panes[n].pane_id, `before-${n}`));
  assert.ok(ptmxBefore >= 5);
  const g1 = await startGateway();
  const call1 = await snapshot(e, 'm4-native-snapshot-1');
  const sup1 = await commanderds();
  assert.equal(sup1.length, 1);
  g1.supervisor = sup1[0];
  await client.close();
  client = null;
  await gateway.close();
  gateway = null;
  assert.ok(await awaitGone(g1.supervisor));
  const shellAfterStop = [];
  for (let n = 0; n < 5; n++)
    shellAfterStop.push(await mark(e, panes[n].pane_id, `after-gateway-stop-${n}`));
  assert.deepEqual(shellAfterStop.map(stable), shellBefore.map(stable));
  assert.deepEqual(stable(await ident(externalHerdr.pid)), stable(serverBefore));
  assert.equal(await ptmx(externalHerdr.pid), ptmxBefore);
  const g2 = await startGateway();
  const call2 = await snapshot(e, 'm4-native-snapshot-2');
  const sup2 = await commanderds();
  assert.equal(sup2.length, 1);
  g2.supervisor = sup2[0];
  assert.notDeepEqual(stable(g2.supervisor), stable(g1.supervisor));
  await client.close();
  client = null;
  const shellAfterRestart = [];
  for (let n = 0; n < 5; n++)
    shellAfterRestart.push(await mark(e, panes[n].pane_id, `after-gateway-restart-${n}`));
  assert.deepEqual(shellAfterRestart.map(stable), shellBefore.map(stable));
  assert.deepEqual(stable(await ident(externalHerdr.pid)), stable(serverBefore));
  assert.equal(await ptmx(externalHerdr.pid), ptmxBefore);
  await gateway.close();
  gateway = null;
  assert.ok(await awaitGone(g2.supervisor));
  receipt.events.push(
    {
      step: 'native_gateway_one',
      execution_mode: g1.health.runtime.execution_mode,
      native_available: g1.health.runtime.native.available,
      supervisor: g1.supervisor,
      ...call1,
    },
    {
      step: 'gateway_commanderd_stop_same_external_herdr',
      old_supervisor_gone: true,
      server: serverBefore,
      shells: shellAfterStop,
      ptmx: ptmxBefore,
      marker_preserved: true,
    },
    {
      step: 'native_gateway_two_fresh_client',
      execution_mode: g2.health.runtime.execution_mode,
      native_available: g2.health.runtime.native.available,
      supervisor: g2.supervisor,
      supervisor_distinct: true,
      ...call2,
    },
    {
      step: 'post_restart_external_herdr_preserved',
      server: await ident(externalHerdr.pid),
      shells: shellAfterRestart,
      ptmx: await ptmx(externalHerdr.pid),
      marker_preserved: true,
    },
    { step: 'final_native_supervisor_cleanup', second_supervisor_gone: true }
  );
  receipt.result = 'pass';
} catch (e) {
  receipt.error = fail(e);
} finally {
  try {
    if (client) await client.close();
    if (gateway) await gateway.close();
  } catch {
    receipt.gateway_cleanup = 'failed';
  }
  if (externalHerdr?.pid) {
    const owned = await maybeIdent(externalHerdr.pid);
    try {
      if (owned) process.kill(-externalHerdr.pid, 'SIGTERM');
    } catch {}
    try {
      await new Promise((r) => externalHerdr.once('close', r));
    } catch {}
    receipt.external_herdr_absent_after_cleanup = (await maybeIdent(externalHerdr.pid)) === null;
  }
  if (root) {
    try {
      await fs.rm(root, { recursive: true, force: true });
    } catch {
      receipt.root_cleanup = 'failed';
    }
  }
  receipt.finished_at = new Date().toISOString();
  console.log(JSON.stringify(receipt));
  process.exitCode = receipt.result === 'pass' ? 0 : 2;
}
