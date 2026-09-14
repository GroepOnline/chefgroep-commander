import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  buildInventory,
  classifyDevice,
  loadFleet,
  normalizeDesired,
  FleetInventoryError,
} from '../../scripts/fleet-inventory.mjs';

const root = process.cwd();
const execFileAsync = promisify(execFile);
const DESIRED_SHA = 'a'.repeat(40);
const DESIRED_DIGEST = 'b'.repeat(64);
const OLD_SHA = 'c'.repeat(40);
const OLD_DIGEST = 'd'.repeat(64);

const desired = normalizeDesired({
  version: '0.2.3',
  source_sha: DESIRED_SHA,
  artifact_digest: DESIRED_DIGEST,
  native_profile: true,
  rollback_source_sha: OLD_SHA,
});

function probe(deviceId, overrides = {}) {
  const base = {
    schema_version: 'fleet-inventory-probe/v1',
    probed_at: '2026-09-13T05:00:00.000Z',
    host: { hostname: 'jan', platform: 'linux', arch: 'x64', node: 'v22.22.1' },
    device_id: { configured: deviceId, reported: deviceId, consistent: true },
    config: { present: true },
    install: {
      root: '/home/x/.local/share/chefgroep-commander',
      current: `/home/x/.local/share/chefgroep-commander/releases/${DESIRED_SHA}`,
      current_sha: DESIRED_SHA,
      previous_sha: OLD_SHA,
      staged_shas: [OLD_SHA, DESIRED_SHA],
    },
    release: {
      version: '0.2.3',
      git_sha: DESIRED_SHA,
      profile: 'native',
      native_target: 'x86_64-unknown-linux-gnu',
      commanderd_sha256: 'e'.repeat(64),
      artifact_digest: DESIRED_DIGEST,
      artifact_digest_source: 'sidecar',
    },
    service: { active: 'active', enabled: 'enabled' },
    gateway: {
      host: '127.0.0.1',
      port: 18791,
      reachable: true,
      ok: true,
      status: 'healthy',
      device_id: deviceId,
      protocol_version: 1,
      execution_mode: 'native',
      native_configured: true,
      native_available: true,
      release: { source_sha: DESIRED_SHA, commanderd_sha256: 'e'.repeat(64) },
      degraded_reasons: [],
    },
    vendor_desktop_commander: { running: false },
    errors: [],
  };
  return deepMerge(base, overrides);
}

function deepMerge(target, source) {
  const out = { ...target };
  for (const [key, value] of Object.entries(source)) {
    out[key] =
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      target[key] &&
      typeof target[key] === 'object'
        ? deepMerge(target[key], value)
        : value;
  }
  return out;
}

function device(id, ring = 'canary') {
  return { device_id: id, target: id, ring, label: id };
}

test('fleet spec fails closed on missing schema, duplicate ids, unknown rings and unsafe targets', () => {
  assert.throws(() => loadFleet({ devices: [] }), FleetInventoryError);
  assert.throws(() => loadFleet({ schema_version: 'fleet/v1', devices: [] }), /no devices/);
  assert.throws(
    () =>
      loadFleet({
        schema_version: 'fleet/v1',
        devices: [
          { device_id: 'a', target: 'a', ring: 'canary' },
          { device_id: 'a', target: 'b', ring: 'canary' },
        ],
      }),
    /duplicate/
  );
  assert.throws(
    () =>
      loadFleet({
        schema_version: 'fleet/v1',
        devices: [{ device_id: 'a', target: 'a', ring: 'prod' }],
      }),
    /ring must be one of/
  );
  assert.throws(
    () =>
      loadFleet({
        schema_version: 'fleet/v1',
        devices: [{ device_id: 'a', target: 'a; rm -rf /', ring: 'canary' }],
      }),
    /valid target/
  );
  const fleet = loadFleet({
    schema_version: 'fleet/v1',
    devices: [{ device_id: 'a', target: 'jan', ring: 'fleet' }],
  });
  assert.deepEqual(fleet.rings, ['canary', 'batch', 'fleet']);
  assert.equal(fleet.devices[0].label, 'jan');
});

test('desired identity requires exact sha and digest', () => {
  assert.throws(
    () => normalizeDesired({ source_sha: 'abc', artifact_digest: DESIRED_DIGEST }),
    /source_sha/
  );
  assert.throws(
    () => normalizeDesired({ source_sha: DESIRED_SHA, artifact_digest: 'zz' }),
    /artifact_digest/
  );
  assert.equal(
    normalizeDesired({ source_sha: DESIRED_SHA.toUpperCase(), artifact_digest: DESIRED_DIGEST })
      .source_sha,
    DESIRED_SHA
  );
});

test('device on desired sha+digest with healthy native gateway is activated and unblocked', () => {
  const record = classifyDevice(device('dev-jan'), desired, { ok: true, probe: probe('dev-jan') });
  assert.equal(record.connectivity, 'online');
  assert.equal(record.classification, 'on_desired');
  assert.equal(record.assignment.state, 'activated');
  assert.equal(record.assignment.observed.health, 'healthy');
  assert.equal(record.evaluation.promotion_blocked, false);
  assert.deepEqual(record.evaluation.reasons, []);
});

test('unreachable probe is offline exception, never success', () => {
  const record = classifyDevice(device('dev-aws'), desired, { ok: false, error: 'probe_exit_255' });
  assert.equal(record.connectivity, 'unreachable');
  assert.equal(record.classification, 'offline');
  assert.equal(record.assignment.state, 'exception');
  assert.equal(record.assignment.observed.health, 'offline');
  assert.equal(record.probe_error, 'probe_exit_255');
  assert.equal(record.evaluation.promotion_blocked, true);
  assert.ok(record.evaluation.reasons.includes('offline_is_exception_not_success'));
  assert.ok(record.evaluation.reasons.includes('probe_unreachable'));
});

test('promotion requires running release identity and matching installed path, not just current manifest', () => {
  for (const [overrides, reason] of [
    [{ gateway: { release: null } }, 'runtime_release_unverified'],
    [
      { gateway: { release: { commanderd_sha256: null } }, release: { commanderd_sha256: null } },
      'runtime_release_unverified',
    ],
    [{ gateway: { release: { source_sha: OLD_SHA } } }, 'runtime_release_mismatch'],
    [{ gateway: { release: { commanderd_sha256: 'f'.repeat(64) } } }, 'runtime_release_mismatch'],
    [{ install: { current_sha: OLD_SHA } }, 'installed_release_path_mismatch'],
  ]) {
    const record = classifyDevice(device('dev-jan'), desired, {
      ok: true,
      probe: probe('dev-jan', overrides),
    });
    assert.equal(record.evaluation.promotion_blocked, true, reason);
    assert.notEqual(record.classification, 'on_desired', reason);
    assert.notEqual(record.assignment.state, 'activated', reason);
    assert.ok(record.evaluation.reasons.includes(reason));
  }
});

test('probe rejects FIFO manifests, symlinked/FIFO/oversized digest records and vendor detection errors', () => {
  for (const variant of ['manifest_fifo', 'digest_symlink', 'digest_fifo', 'digest_oversize']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-special-'));
    try {
      const installRoot = path.join(home, 'install');
      const release = path.join(installRoot, 'releases', DESIRED_SHA);
      fs.mkdirSync(release, { recursive: true });
      fs.symlinkSync(release, path.join(installRoot, 'current'));
      const manifest = path.join(release, 'release-manifest.json');
      fs.writeFileSync(
        manifest,
        JSON.stringify({ product: 'chefgroep-commander', schema_version: 2, git_sha: DESIRED_SHA })
      );
      const digest = path.join(installRoot, 'releases', `${DESIRED_SHA}.artifact.sha256`);
      if (variant === 'manifest_fifo') fs.unlinkSync(manifest);
      if (variant.endsWith('_fifo')) {
        const result = spawnSync('mkfifo', [variant === 'manifest_fifo' ? manifest : digest]);
        assert.equal(result.status, 0);
      } else if (variant === 'digest_symlink') {
        const target = path.join(home, 'outside');
        fs.writeFileSync(target, `${DESIRED_DIGEST}\n`);
        fs.symlinkSync(target, digest);
      } else fs.writeFileSync(digest, `${DESIRED_DIGEST}${' '.repeat(300)}`);
      const bin = path.join(home, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 3\n', { mode: 0o700 });
      fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 2\n', { mode: 0o700 });
      const configRoot = path.join(home, '.config/chefgroep-commander');
      fs.mkdirSync(configRoot, { recursive: true });
      fs.writeFileSync(path.join(configRoot, 'env'), 'COMMANDER_HOST=invalid.example\n');
      const result = spawnSync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: path.join(home, '.config'),
          COMMANDER_INSTALL_ROOT: installRoot,
          PATH: `${bin}:${process.env.PATH}`,
        },
      });
      assert.equal(result.status, 0, `${variant}: ${result.error || result.stderr}`);
      const report = JSON.parse(result.stdout);
      assert.equal(report.vendor_desktop_commander.running, null);
      if (variant === 'manifest_fifo') assert.equal(report.release, null);
      else assert.equal(report.release.artifact_digest, null);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

test('probe does not coerce malformed native boolean health fields into positive evidence', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-booleans-'));
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        status: 'healthy',
        runtime: { execution_mode: 'native', native: { configured: 'false', available: 1 } },
      })
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const config = path.join(home, '.config/chefgroep-commander');
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(
      path.join(config, 'env'),
      `COMMANDER_HOST=127.0.0.1\nCOMMANDER_PORT=${server.address().port}\n`
    );
    const { stdout } = await execFileAsync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') },
    });
    const report = JSON.parse(stdout);
    assert.equal(report.gateway.native_configured, null);
    assert.equal(report.gateway.native_available, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('device still on the previous release is behind and drifted with desired staged', () => {
  const record = classifyDevice(device('dev-joep'), desired, {
    ok: true,
    probe: probe('dev-joep', {
      install: { current_sha: OLD_SHA, previous_sha: null, staged_shas: [OLD_SHA, DESIRED_SHA] },
      release: { version: '0.2.2', git_sha: OLD_SHA, artifact_digest: OLD_DIGEST },
      gateway: { release: { source_sha: OLD_SHA } },
    }),
  });
  assert.equal(record.classification, 'behind');
  assert.equal(record.assignment.observed.health, 'drifted');
  assert.equal(record.assignment.state, 'staged');
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('same sha with unrecorded artifact digest is digest drift, not compatibility success', () => {
  const record = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan', {
      release: { artifact_digest: null, artifact_digest_source: 'missing' },
    }),
  });
  assert.equal(record.classification, 'digest_drift');
  assert.equal(record.assignment.observed.health, 'drifted');
  assert.ok(record.evaluation.reasons.includes('artifact_digest_unrecorded'));
  assert.ok(
    record.evaluation.reasons.includes('native_profile_digest_mismatch_not_compatibility_success')
  );
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('rolled back device reports rolled_back state', () => {
  const record = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan', {
      install: { current_sha: OLD_SHA, previous_sha: DESIRED_SHA },
      release: { version: '0.2.2', git_sha: OLD_SHA, artifact_digest: OLD_DIGEST },
      gateway: { release: { source_sha: OLD_SHA } },
    }),
  });
  assert.equal(record.assignment.state, 'rolled_back');
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('hostname is not identity: mismatching reported device_id blocks', () => {
  const record = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan-2'),
  });
  assert.equal(record.classification, 'identity_mismatch');
  assert.ok(record.evaluation.reasons.includes('device_id_mismatch'));
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('gateway down on installed release is unhealthy even with valid manifest', () => {
  const record = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan', {
      gateway: { reachable: false, ok: null, status: null, device_id: null },
    }),
  });
  assert.equal(record.classification, 'unhealthy');
  assert.ok(record.evaluation.reasons.includes('gateway_unreachable'));
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('vendor still running on a converged device and non-native execution both block', () => {
  const vendor = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan', { vendor_desktop_commander: { running: true } }),
  });
  assert.equal(vendor.classification, 'on_desired');
  assert.ok(vendor.evaluation.reasons.includes('vendor_desktop_commander_still_running'));
  assert.equal(vendor.evaluation.promotion_blocked, true);

  const compat = classifyDevice(device('dev-jan'), desired, {
    ok: true,
    probe: probe('dev-jan', { gateway: { execution_mode: 'compatibility' } }),
  });
  assert.ok(compat.evaluation.reasons.includes('execution_mode_not_native'));
  assert.equal(compat.evaluation.promotion_blocked, true);
});

test('native promotion requires explicit healthy gateway, runtime, release, vendor and live identity proof', () => {
  const cases = [
    {
      name: 'missing gateway status',
      overrides: { gateway: { status: null } },
      reason: 'gateway_status_not_healthy',
      health: 'unhealthy',
    },
    {
      name: 'degraded gateway status',
      overrides: { gateway: { status: 'degraded' } },
      reason: 'gateway_status_degraded',
      health: 'degraded',
    },
    {
      name: 'missing native execution mode',
      overrides: { gateway: { execution_mode: null } },
      reason: 'execution_mode_not_native',
    },
    {
      name: 'native runtime not configured',
      overrides: { gateway: { native_configured: false } },
      reason: 'native_not_configured',
    },
    {
      name: 'native runtime availability unknown',
      overrides: { gateway: { native_available: null } },
      reason: 'native_not_available',
    },
    {
      name: 'source profile release',
      overrides: { release: { profile: 'source' } },
      reason: 'release_profile_not_native',
    },
    {
      name: 'vendor state unknown',
      overrides: { vendor_desktop_commander: { running: null } },
      reason: 'vendor_desktop_commander_state_unverified',
    },
    {
      name: 'missing live gateway device id',
      overrides: { gateway: { device_id: null } },
      reason: 'gateway_device_id_unverified',
    },
  ];

  for (const { name, overrides, reason, health = 'healthy' } of cases) {
    const record = classifyDevice(device('dev-jan'), desired, {
      ok: true,
      probe: probe('dev-jan', overrides),
    });
    assert.equal(record.classification, 'on_desired', name);
    assert.equal(record.assignment.observed.health, health, name);
    assert.ok(record.evaluation.reasons.includes(reason), name);
    assert.equal(record.evaluation.promotion_blocked, true, name);
  }
});

test('vendor-only host without Commander release is not_installed/vendor_only and blocked', () => {
  const record = classifyDevice(device('dev-bc'), desired, {
    ok: true,
    probe: probe('dev-bc', {
      release: null,
      install: { current: null, current_sha: null, previous_sha: null, staged_shas: [] },
      gateway: { reachable: false, ok: null, device_id: null },
      vendor_desktop_commander: { running: true },
    }),
  });
  assert.equal(record.classification, 'vendor_only');
  assert.equal(record.assignment.state, 'preflight');
  assert.ok(record.evaluation.reasons.includes('commander_release_not_installed'));
  assert.equal(record.evaluation.promotion_blocked, true);
});

test('rings gate promotion and offline devices never count toward convergence', () => {
  const fleet = loadFleet({
    schema_version: 'fleet/v1',
    devices: [
      { device_id: 'dev-jan', target: 'jan', ring: 'canary' },
      { device_id: 'dev-joep', target: 'joep', ring: 'batch' },
      { device_id: 'dev-aws', target: 'aws', ring: 'batch' },
      { device_id: 'dev-bc', target: 'bc-scan-1', ring: 'fleet' },
    ],
  });
  const probes = new Map([
    ['dev-jan', { ok: true, probe: probe('dev-jan') }],
    [
      'dev-joep',
      {
        ok: true,
        probe: probe('dev-joep', {
          install: { current_sha: OLD_SHA, previous_sha: null, staged_shas: [OLD_SHA] },
          release: { version: '0.2.2', git_sha: OLD_SHA, artifact_digest: OLD_DIGEST },
          gateway: { release: { source_sha: OLD_SHA } },
        }),
      },
    ],
    ['dev-aws', { ok: false, error: 'probe_exit_255' }],
    ['dev-bc', { ok: true, probe: probe('dev-bc') }],
  ]);
  const inventory = buildInventory({
    fleet,
    desired,
    probeResults: probes,
    now: new Date('2026-09-13T05:00:00Z'),
  });
  assert.equal(inventory.schema_version, 'fleet-inventory/v1');
  assert.equal(inventory.summary.total, 4);
  assert.equal(inventory.summary.on_desired, 2);
  assert.equal(inventory.summary.behind, 1);
  assert.equal(inventory.summary.offline, 1);
  assert.equal(inventory.summary.converged, false);
  assert.equal(inventory.summary.promotion_blocked, true);
  assert.deepEqual(inventory.summary.exceptions.sort(), ['dev-aws', 'dev-joep']);

  const [canary, batch, fleetRing] = inventory.rings;
  assert.equal(canary.promotion_blocked, false);
  assert.equal(canary.entry_allowed, true);
  assert.equal(batch.entry_allowed, true);
  assert.equal(batch.promotion_blocked, true);
  assert.deepEqual(batch.blocked.sort(), ['dev-aws', 'dev-joep']);
  assert.equal(batch.offline, 1);
  assert.equal(fleetRing.entry_allowed, false);

  const schema = JSON.parse(fs.readFileSync('docs/fleet-inventory.schema.json', 'utf8'));
  for (const key of schema.required) assert.ok(key in inventory, `missing ${key}`);
  for (const record of inventory.devices) {
    for (const key of schema.properties.devices.items.required)
      assert.ok(key in record, `device missing ${key}`);
    assert.ok(
      schema.properties.devices.items.properties.classification.enum.includes(record.classification)
    );
  }
  for (const key of schema.properties.summary.required)
    assert.ok(key in inventory.summary, `summary missing ${key}`);
});

test('fully converged fleet is converged with no exceptions', () => {
  const fleet = loadFleet({
    schema_version: 'fleet/v1',
    rings: ['canary', 'fleet'],
    devices: [
      { device_id: 'dev-jan', target: 'jan', ring: 'canary' },
      { device_id: 'dev-joep', target: 'joep', ring: 'fleet' },
    ],
  });
  const probes = new Map([
    ['dev-jan', { ok: true, probe: probe('dev-jan') }],
    ['dev-joep', { ok: true, probe: probe('dev-joep') }],
  ]);
  const inventory = buildInventory({ fleet, desired, probeResults: probes });
  assert.equal(inventory.summary.converged, true);
  assert.equal(inventory.summary.promotion_blocked, false);
  assert.ok(inventory.rings.every((ring) => ring.entry_allowed && !ring.promotion_blocked));
});

test('CLI runs the probe transport per target, writes the report and exits 2 while blocked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-fleet-inv-'));
  try {
    const fake = path.join(dir, 'fake-probe.mjs');
    fs.writeFileSync(
      fake,
      `
const target = process.argv[2];
let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
if (!stdin.includes('fleet-inventory-probe/v1')) { process.stderr.write('probe source not piped'); process.exit(3); }
if (target === 'aws') process.exit(255);
process.stdout.write(JSON.stringify(${JSON.stringify(probe('DEVICE'))}).replaceAll('DEVICE', target === 'jan' ? 'dev-jan' : 'dev-other'));
`
    );
    const fleetFile = path.join(dir, 'fleet.json');
    fs.writeFileSync(
      fleetFile,
      JSON.stringify({
        schema_version: 'fleet/v1',
        devices: [
          { device_id: 'dev-jan', target: 'jan', ring: 'canary', label: 'jan · Linux' },
          { device_id: 'dev-aws', target: 'aws', ring: 'batch' },
        ],
      })
    );
    const out = path.join(dir, 'inventory.json');
    const result = spawnSync(
      process.execPath,
      [
        'scripts/fleet-inventory.mjs',
        '--fleet',
        fleetFile,
        '--desired-sha',
        DESIRED_SHA,
        '--desired-digest',
        DESIRED_DIGEST,
        '--desired-version',
        '0.2.3',
        '--probe-cmd',
        `${process.execPath} ${fake} {target}`,
        '--out',
        out,
      ],
      { cwd: root, encoding: 'utf8' }
    );
    assert.equal(result.status, 2, result.stderr);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.desired.version, '0.2.3');
    const jan = report.devices.find((entry) => entry.device_id === 'dev-jan');
    const aws = report.devices.find((entry) => entry.device_id === 'dev-aws');
    assert.equal(jan.classification, 'on_desired');
    assert.equal(jan.label, 'jan · Linux');
    assert.equal(aws.classification, 'offline');
    assert.equal(aws.probe_error, 'probe_exit_255');
    assert.equal(report.summary.converged, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI fails closed without desired identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-fleet-inv-'));
  try {
    const fleetFile = path.join(dir, 'fleet.json');
    fs.writeFileSync(
      fleetFile,
      JSON.stringify({
        schema_version: 'fleet/v1',
        devices: [{ device_id: 'dev-jan', target: 'jan', ring: 'canary' }],
      })
    );
    const result = spawnSync(
      process.execPath,
      ['scripts/fleet-inventory.mjs', '--fleet', fleetFile],
      {
        cwd: root,
        encoding: 'utf8',
      }
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source_sha/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on-device probe reads manifest, digest sidecar, config identity and loopback healthz without mutating anything', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-home-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-bin-'));
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          status: 'healthy',
          device_id: 'dev-fixture',
          protocol_version: 1,
          release: { source_sha: DESIRED_SHA, commanderd_sha256: 'e'.repeat(64) },
          runtime: {
            execution_mode: 'native',
            native: { configured: true, available: true },
            degraded_reasons: [],
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const installRoot = path.join(home, '.local', 'share', 'chefgroep-commander');
    const release = path.join(installRoot, 'releases', DESIRED_SHA);
    fs.mkdirSync(release, { recursive: true });
    fs.mkdirSync(path.join(installRoot, 'releases', OLD_SHA), { recursive: true });
    fs.writeFileSync(
      path.join(release, 'release-manifest.json'),
      JSON.stringify({
        product: 'chefgroep-commander',
        schema_version: 2,
        artifact_format: 'runtime-native-tar-gzip-v2',
        version: '0.2.3',
        git_sha: DESIRED_SHA,
        native_target: 'x86_64-unknown-linux-gnu',
        commanderd_path: 'bin/commanderd',
        commanderd_sha256: 'e'.repeat(64),
      })
    );
    fs.writeFileSync(
      path.join(installRoot, 'releases', `${DESIRED_SHA}.artifact.sha256`),
      `${DESIRED_DIGEST}\n`
    );
    fs.symlinkSync(release, path.join(installRoot, 'current'));
    fs.symlinkSync(path.join(installRoot, 'releases', OLD_SHA), path.join(installRoot, 'previous'));
    const configRoot = path.join(home, '.config', 'chefgroep-commander');
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      path.join(configRoot, 'env'),
      `COMMANDER_HOST=127.0.0.1\nCOMMANDER_PORT=${port}\nCOMMANDER_DEVICE_ID=dev-fixture\nCOMMANDER_TOKEN=super-secret-value\n`
    );
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\necho active\n', { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });

    const before = snapshotTree(installRoot);
    // The healthz server lives in this process, so the probe must run asynchronously.
    const result = await execFileAsync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        PATH: `${bin}:${process.env.PATH}`,
      },
    });
    assert.doesNotMatch(result.stdout, /super-secret-value/);
    const report = JSON.parse(result.stdout);
    assert.equal(report.schema_version, 'fleet-inventory-probe/v1');
    assert.equal(report.device_id.configured, 'dev-fixture');
    assert.equal(report.device_id.reported, 'dev-fixture');
    assert.equal(report.device_id.consistent, true);
    assert.equal(report.install.current_sha, DESIRED_SHA);
    assert.equal(report.install.previous_sha, OLD_SHA);
    assert.deepEqual(report.install.staged_shas, [DESIRED_SHA, OLD_SHA].sort());
    assert.equal(report.release.version, '0.2.3');
    assert.equal(report.release.git_sha, DESIRED_SHA);
    assert.equal(report.release.profile, 'native');
    assert.equal(report.release.artifact_digest, DESIRED_DIGEST);
    assert.equal(report.release.artifact_digest_source, 'sidecar');
    assert.equal(report.service.active, 'active');
    assert.equal(report.gateway.reachable, true);
    assert.equal(report.gateway.execution_mode, 'native');
    assert.equal(report.vendor_desktop_commander.running, false);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(snapshotTree(installRoot), before);

    const record = classifyDevice(device('dev-fixture'), desired, { ok: true, probe: report });
    assert.equal(record.classification, 'on_desired');
    assert.equal(record.evaluation.promotion_blocked, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const dir of [home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on-device probe rejects hostname lookalikes instead of making external requests', () => {
  for (const host of ['127.attacker.example', '100.attacker.example', 'fdattacker.example']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-host-'));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-bin-'));
    try {
      const configRoot = path.join(home, '.config', 'chefgroep-commander');
      fs.mkdirSync(configRoot, { recursive: true });
      fs.writeFileSync(path.join(configRoot, 'env'), `COMMANDER_HOST=${host}\nCOMMANDER_PORT=80\n`);
      fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 3\n', { mode: 0o700 });
      fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });

      const result = spawnSync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: path.join(home, '.config'),
          PATH: `${bin}:${process.env.PATH}`,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.gateway.host, host);
      assert.equal(report.gateway.reachable, false);
      assert.ok(report.errors.includes('gateway_host_not_private'));
    } finally {
      for (const dir of [home, bin]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('on-device probe refuses a symlinked release manifest', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-manifest-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-bin-'));
  try {
    const installRoot = path.join(home, '.local', 'share', 'chefgroep-commander');
    const release = path.join(installRoot, 'releases', DESIRED_SHA);
    fs.mkdirSync(release, { recursive: true });
    const forgedManifest = path.join(home, 'forged-release-manifest.json');
    fs.writeFileSync(
      forgedManifest,
      JSON.stringify({
        product: 'chefgroep-commander',
        schema_version: 2,
        version: 'forged',
        git_sha: DESIRED_SHA,
      })
    );
    fs.symlinkSync(forgedManifest, path.join(release, 'release-manifest.json'));
    fs.symlinkSync(release, path.join(installRoot, 'current'));
    const configRoot = path.join(home, '.config', 'chefgroep-commander');
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(path.join(configRoot, 'env'), 'COMMANDER_HOST=external.example\n');
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 3\n', { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });

    const result = spawnSync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        PATH: `${bin}:${process.env.PATH}`,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.release, null);
    assert.ok(report.errors.includes('release_manifest_is_symlink'));
  } finally {
    for (const dir of [home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on-device probe with no install and no gateway reports offline-safe nulls', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-empty-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-probe-bin-'));
  // Reserve a loopback port and close it again so the probe targets a port nothing listens on,
  // rather than whatever gateway happens to run on the default port in this environment.
  const closedPort = await new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
  try {
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 3\n', { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const configRoot = path.join(home, '.config', 'chefgroep-commander');
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      path.join(configRoot, 'env'),
      `COMMANDER_HOST=127.0.0.1\nCOMMANDER_PORT=${closedPort}\n`
    );
    const result = spawnSync(process.execPath, ['deploy/linux/inventory-probe.mjs'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        PATH: `${bin}:${process.env.PATH}`,
        COMMANDER_PROBE_HEALTH_TIMEOUT_MS: '500',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.release, null);
    assert.equal(report.install.current_sha, null);
    assert.equal(report.gateway.reachable, false);
    assert.equal(report.device_id.configured, null);
    assert.equal(report.device_id.reported, null);
    const record = classifyDevice(device('dev-x'), desired, { ok: true, probe: report });
    assert.equal(record.classification, 'not_installed');
    assert.ok(record.evaluation.reasons.includes('device_id_unverified'));
    assert.equal(record.evaluation.promotion_blocked, true);
  } finally {
    for (const dir of [home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function snapshotTree(dir) {
  const entries = [];
  const walk = (current) => {
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      const stat = fs.lstatSync(full);
      entries.push([
        path.relative(dir, full),
        stat.mode,
        stat.size,
        stat.isSymbolicLink() ? fs.readlinkSync(full) : null,
      ]);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return entries;
}
