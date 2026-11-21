#!/usr/bin/env node
// run-demo.mjs — scripted end-to-end walk of all 8 commander tools.
// Run on the CLIENT host after start-tunnel.sh is up.
//
//   COMMANDER_MCP_TOKEN=… node run-demo.mjs [--url http://127.0.0.1:18080/mcp]
//
// Writes demo/showcase/evidence/<timestamp>/{step-NN-*.json, screenshot.png,
// SUMMARY.md} and exits non-zero on the first *unexpected* failure. Steps that
// depend on optional host features (agent binaries, specific systemd units, a
// GUI app) are reported as `skipped` — an honest skip is not a failure.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.argv.includes('--url')
  ? process.argv[process.argv.indexOf('--url') + 1]
  : (process.env.MCP_URL ?? 'http://127.0.0.1:18080/mcp');
const token = process.env.COMMANDER_MCP_TOKEN?.trim();
if (!token) {
  console.error('set COMMANDER_MCP_TOKEN (see $DEMO_HOME/token on the server)');
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
// Anchor to the script dir, not cwd: the documented repo-root invocation would
// otherwise drop evidence in <repo>/evidence, which nothing ignores.
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'evidence', stamp);
fs.mkdirSync(out, { recursive: true });

const summary = [];
let session = null;
const rpc = async (method, params, notify = false) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      ...(session ? { 'mcp-session-id': session } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(notify ? {} : { id: Math.floor(Math.random() * 1e9) }),
      method,
      params,
    }),
  });
  session = res.headers.get('mcp-session-id') ?? session;
  const text = await res.text();
  if (!text.trim()) return {};
  const last = text
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .pop();
  return last ? JSON.parse(last.slice(5)) : JSON.parse(text);
};
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  return r.result ?? r;
};
const step = async (n, label, fn) => {
  process.stdout.write(`\n=== step ${n}: ${label}\n`);
  try {
    const r = await fn();
    const file = path.join(out, `step-${String(n).padStart(2, '0')}.json`);
    fs.writeFileSync(file, JSON.stringify(r, null, 2));
    const isErr = r.isError === true || r.error;
    summary.push({ n, label, status: isErr ? 'FAILED' : 'ok', file });
    console.log(`  → ${isErr ? 'FAILED' : 'ok'} (${path.basename(file)})`);
    return r;
  } catch (e) {
    summary.push({ n, label, status: `ERROR: ${e.message}` });
    console.log(`  → ERROR ${e.message}`);
    return { error: e.message };
  }
};
const skip = (n, label, reason) => {
  summary.push({ n, label, status: `skipped: ${reason}` });
  console.log(`\n=== step ${n}: ${label}\n  → skipped: ${reason}`);
};

// --- handshake -------------------------------------------------------------
await step(1, 'MCP initialize + tools/list (expect 8 tools)', async () => {
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'commander-showcase', version: '1.0.0' },
  });
  await rpc('notifications/initialized', {}, true);
  const list = await rpc('tools/list', {});
  const tools = (list.result?.tools ?? []).map((t) => t.name);
  const error =
    init.error ??
    list.error ??
    (tools.length === 8 ? null : `expected 8 tools, got ${tools.length}`);
  return { ...(error ? { error } : {}), init: init.result ?? init, tools };
});

// --- discovery -------------------------------------------------------------
const devices = await step(2, 'machine.devices — pick the local desktop', () =>
  call('machine.devices', {})
);
const device = devices.structuredContent?.devices?.[0]?.device_id;
if (!device) {
  console.error('no device advertised — server misconfigured?');
  process.exit(1);
}
console.log(`  device: ${device}`);

const homeR = await step(3, 'machine.run printenv HOME (discover server paths)', () =>
  call('machine.run', { device_id: device, executable: '/usr/bin/printenv', argv: ['HOME'] })
);
const serverHome = (homeR.structuredContent?.stdout ?? '').trim() || null;
// server.mjs allowlists the desktop dir that exists at gateway start
// (~/Desktop or ~/Bureaublad) plus COMMANDER_DEMO_HOME (~/commander-demo),
// which is always allowed. Probe for an existing desktop dir — argv is
// literal, ~ is never expanded — and fall back to demo home so workspace
// steps do not hit POLICY_DENIED on localized or headless hosts.
let demoBase = serverHome ? `${serverHome}/commander-demo` : null;
for (const d of ['Desktop', 'Bureaublad']) {
  if (!serverHome) break;
  const probe = await call('machine.run', {
    device_id: device,
    executable: '/usr/bin/test',
    argv: ['-d', `${serverHome}/${d}`],
  });
  fs.writeFileSync(
    path.join(out, `probe-desktop-${d.toLowerCase()}.json`),
    JSON.stringify(probe, null, 2)
  );
  if (probe.structuredContent?.exit_code === 0) {
    demoBase = `${serverHome}/${d}`;
    break;
  }
}
const demoDir =
  process.env.SERVER_DEMO_DIR ?? (demoBase ? `${demoBase}/commander-demo` : 'commander-demo');
console.log(`  server home: ${serverHome}; demo dir: ${demoDir}`);

// --- visible actions --------------------------------------------------------
await step(4, `machine.run mkdir -p ${demoDir}`, () =>
  call('machine.run', { device_id: device, executable: '/bin/mkdir', argv: ['-p', demoDir] })
);

const write = await step(5, 'machine.run tee hello.txt (stdin path)', () =>
  call('machine.run', {
    device_id: device,
    executable: '/usr/bin/tee',
    argv: [`${demoDir}/hello-from-client.txt`],
    stdin: `written via commander MCP at ${new Date().toISOString()}\n`,
  })
);
const writeJob = write.structuredContent?.job_id;

await step(6, `machine.run git init in ${demoDir} (workspace-ready)`, () =>
  call('machine.run', { device_id: device, executable: '/usr/bin/git', argv: ['init', demoDir] })
);

// GUI apps stay alive while their window is open, so machine.run would block
// on them until the timeout kills the whole process group. Probe -x first,
// then launch via setsid --fork: the run itself exits immediately and the GUI
// process lives on in its own session, surviving until the screenshot.
const launchGui = async (n, label, bins, arg) => {
  const attempts = [];
  let opened = null;
  for (const bin of bins) {
    const binPath = `/usr/bin/${bin}`;
    const probe = await call('machine.run', {
      device_id: device,
      executable: '/usr/bin/test',
      argv: ['-x', binPath],
    });
    if (probe.structuredContent?.exit_code !== 0) {
      attempts.push({
        bin,
        skipped: probe.error || probe.isError ? 'probe failed' : 'not installed',
        probe,
      });
      continue;
    }
    const r = await call('machine.run', {
      device_id: device,
      executable: '/usr/bin/setsid',
      argv: ['--fork', binPath, arg],
      env_overlay: { DISPLAY: ':0' },
      timeout_ms: 8000,
    });
    attempts.push({ bin, response: r });
    if (r.error || !Number.isInteger(r.structuredContent?.exit_code) || r.structuredContent.exit_code !== 0) {
      continue;
    }
    // setsid -f returns before the child execs — verify the app is actually
    // alive (it may still fail on e.g. X auth). xdg-open delegates and exits
    // legitimately, so its setsid result is the best signal available.
    if (bin === 'xdg-open') {
      opened = bin;
      break;
    }
    // Launcher wrappers re-exec (chromium -> /usr/lib/chromium/chromium,
    // google-chrome -> /opt/google/chrome/chrome), so a ^/usr/bin/<bin> cmdline
    // match rejects successful handoffs. Our arg (dir/URL) survives exec in
    // argv — probe for it, retrying while the app comes up, with a basename
    // fallback for launchers that drop argv.
    let alive = false;
    const probes = [];
    for (let i = 0; i < 3 && !alive; i++) {
      if (i) {
        await call('machine.run', {
          device_id: device,
          executable: '/usr/bin/sleep',
          argv: ['1'],
        });
      }
      const p = await call('machine.run', {
        device_id: device,
        executable: '/usr/bin/pgrep',
        argv: ['-f', arg],
      });
      probes.push(p);
      alive = p.structuredContent?.exit_code === 0;
    }
    if (!alive) {
      const p = await call('machine.run', {
        device_id: device,
        executable: '/usr/bin/pgrep',
        argv: ['-f', `(^|/)${bin}( |$)`],
      });
      probes.push(p);
      alive = p.structuredContent?.exit_code === 0;
    }
    attempts.push({ bin, liveness: probes });
    if (alive) {
      opened = bin;
      break;
    }
  }
  fs.writeFileSync(
    path.join(out, `step-${String(n).padStart(2, '0')}.json`),
    JSON.stringify({ opened, attempts }, null, 2)
  );
  if (opened) summary.push({ n, label, status: `ok (${opened})` });
  else skip(n, label, `none found/launchable (tried ${bins.join(', ')})`);
};

await launchGui(7, `open file manager on ${demoDir}`, [
  'dolphin',
  'nautilus',
  'nemo',
  'thunar',
  'xdg-open',
], demoDir);
await launchGui(8, 'open browser to auth discovery doc', [
  'google-chrome',
  'chromium',
  'firefox',
  'xdg-open',
], 'https://auth.chefgroep.nl/.well-known/openid-configuration');

// --- screenshots ------------------------------------------------------------
const shot = await step(9, 'machine.screenshot — capture the desktop', () =>
  call('machine.screenshot', { device_id: device, include_image: true })
);
{
  const img = shot.structuredContent?.image ?? shot.content?.find((c) => c.type === 'image');
  if (img?.data)
    fs.writeFileSync(path.join(out, 'screenshot.png'), Buffer.from(img.data, 'base64'));
}

// --- workspace --------------------------------------------------------------
await step(10, `machine.workspace identify ${demoDir}`, () =>
  call('machine.workspace', { device_id: device, action: 'identify', root: demoDir })
);
const ws = await step(11, `machine.workspace claim ${demoDir}`, () =>
  call('machine.workspace', {
    device_id: device,
    action: 'claim',
    root: demoDir,
    owner_id: 'commander-showcase',
  })
);
await step(12, 'machine.workspace read hello-from-client.txt', () =>
  call('machine.workspace', {
    device_id: device,
    action: 'read',
    root: demoDir,
    path: 'hello-from-client.txt',
  })
);

// The claim lease otherwise stays active for its default TTL and blocks other
// owners' mutations on this workspace; release it once the reads are done.
const wsLeaseId = ws.structuredContent?.lease?.lease_id;
if (wsLeaseId) {
  await step('12b', 'machine.workspace release claim lease', () =>
    call('machine.workspace', {
      device_id: device,
      action: 'release',
      root: demoDir,
      owner_id: 'commander-showcase',
      lease_id: wsLeaseId,
    })
  );
}

// --- lease on a real job -----------------------------------------------------
if (writeJob) {
  const lease = await step(13, `machine.lease acquire on ${writeJob}`, () =>
    call('machine.lease', {
      device_id: device,
      action: 'acquire',
      resource_type: 'job',
      resource_id: writeJob,
      owner_id: 'commander-showcase',
      ttl_ms: 60000,
    })
  );
  const leaseId = lease.structuredContent?.lease?.lease_id;
  if (leaseId) {
    await step(14, `machine.lease release ${leaseId}`, () =>
      call('machine.lease', {
        device_id: device,
        action: 'release',
        resource_type: 'job',
        resource_id: writeJob,
        owner_id: 'commander-showcase',
        lease_id: leaseId,
      })
    );
  } else {
    skip(14, 'machine.lease release', 'acquire did not return a lease_id');
  }
} else {
  skip(13, 'machine.lease acquire', 'no live job_id (step 5 failed)');
}

// --- service introspection ----------------------------------------------------
{
  const probes = [
    ...['commanderd.service', 'dbus.service', 'ssh.service'].map((u) => ({
      scope: 'user',
      unit: u,
    })),
    ...['commanderd.service', 'dbus.service', 'ssh.service', 'cron.service'].map((u) => ({
      scope: 'system',
      unit: u,
    })),
  ];
  let done = false;
  const errors = [];
  for (const { scope, unit } of probes) {
    const r = await call('machine.service', {
      device_id: device,
      action: 'status',
      scope,
      unit,
    });
    if (!r.error && !r.isError) {
      fs.writeFileSync(path.join(out, 'step-15.json'), JSON.stringify(r, null, 2));
      const st = r.structuredContent?.observed?.active_state ?? 'queried';
      summary.push({
        n: 15,
        label: `machine.service status ${unit} (${scope})`,
        status: `ok (${st})`,
      });
      console.log(`\n=== step 15: machine.service status ${unit} (${scope}) → ok (${st})`);
      done = true;
      break;
    }
    errors.push({ scope, unit, response: r });
  }
  if (!done) {
    // A missing unit answers cleanly (LoadState=not-found), so reaching here
    // means every probe hit a policy/controller error — that is a FAILED
    // read-only check, not an honest skip.
    fs.writeFileSync(
      path.join(out, 'step-15.json'),
      JSON.stringify({ errors }, null, 2)
    );
    summary.push({ n: 15, label: 'machine.service status', status: 'FAILED' });
    console.log('\n=== step 15: machine.service status → FAILED (all probes errored)');
  }
}

// --- task (agent-type dependent) ----------------------------------------------
{
  const which = await call('machine.run', {
    device_id: device,
    executable: '/usr/bin/which',
    argv: ['cursor-agent', 'codex', 'cline'],
  });
  const found = (which.structuredContent?.stdout ?? '').trim();
  // machine.run marks any nonzero exit isError — `which` exits 1 when ANY
  // requested binary is missing, even when another was found. Only a run
  // with no exit_code at all (RPC error / failed launch) is a real failure.
  if (!Number.isInteger(which.structuredContent?.exit_code)) {
    fs.writeFileSync(path.join(out, 'step-16.json'), JSON.stringify(which, null, 2));
    summary.push({ n: 16, label: 'machine.task run', status: 'FAILED' });
    console.log('\n=== step 16: machine.task run → FAILED (which probe errored)');
  } else if (!found) {
    skip(
      16,
      'machine.task run',
      'no agent binary on server (agent_type needs cursor/codex/cline installed)'
    );
  } else {
    const agentType = found.includes('cursor')
      ? 'cursor'
      : found.includes('codex')
        ? 'codex'
        : 'cline';
    const task = await step(16, `machine.task run (${agentType})`, () =>
      call('machine.task', {
        device_id: device,
        action: 'run',
        agent_type: agentType,
        prompt: 'Reply with exactly: commander-task-ok',
        cwd: demoDir,
        timeout_ms: 120000,
      })
    );
    const taskId = task.structuredContent?.task_id;
    if (taskId)
      await step(17, `machine.task status ${taskId}`, () =>
        call('machine.task', { device_id: device, action: 'status', task_id: taskId })
      );
  }
}

// --- job ledger ----------------------------------------------------------------
await step(18, 'machine.job list — audit ledger', () =>
  call('machine.job', { device_id: device, action: 'list' })
);

// --- summary -------------------------------------------------------------------
const lines = [
  `# commander showcase — ${stamp}`,
  '',
  `device: ${device}`,
  `demo dir: ${demoDir}`,
  '',
  '| step | action | result |',
  '| --- | --- | --- |',
  ...summary.map((s) => `| ${s.n} | ${s.label} | ${s.status} |`),
];
fs.writeFileSync(path.join(out, 'SUMMARY.md'), lines.join('\n'));
console.log(`\n${lines.join('\n')}\n\nevidence: ${out}`);

const failed = summary.filter((s) => s.status === 'FAILED' || String(s.status).startsWith('ERROR'));
process.exit(failed.length ? 1 : 0);
