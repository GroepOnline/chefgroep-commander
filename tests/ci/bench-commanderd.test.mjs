import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  summarize,
  series,
  spawnObserved,
  waitClose,
  stopObserved,
  readReady,
  runTrueCommander,
  writeBaseline,
  runCli,
} from '../../scripts/bench-commanderd.mjs';

function completeReport() {
  const sample = { n: 5, min: 1, median: 2, max: 3 };
  return {
    schema_version: 2,
    errors: [],
    source: { sha256: 'a'.repeat(64) },
    binary: { sha256: 'b'.repeat(64) },
    idle: {
      pairs: 5,
      commanderd: { rss_kib: sample, cpu_pct_one_core: sample },
      node: { rss_kib: sample, cpu_pct_one_core: sample },
    },
    run_bin_true: { pairs: 5, commanderd_ms: sample, node_ms: sample },
    limiter_probe: { no_args_ms: sample },
  };
}

const fixture = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('summaries reject unusable values and preserve odd/even medians', () => {
  assert.deepEqual(summarize([3, 1, 2]), { n: 3, min: 1, median: 2, max: 3 });
  assert.equal(summarize([4, 1, 3, 2]).median, 2.5);
  for (const bad of [[], [NaN], [Infinity], [-1]]) assert.throws(() => summarize(bad));
  const errors = [];
  assert.equal(series([], 'absent', errors), null);
  assert.deepEqual(errors, ['absent: no samples']);
});

test(
  'child completion waits for inherited stdout to close after exit',
  { timeout: 10_000 },
  async () => {
    const descendant = 'setTimeout(() => { process.stdout.write("tail\\n"); }, 150)';
    const observed = spawnObserved(
      process.execPath,
      [
        '-e',
        `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {stdio: ['ignore', 1, 2]}).unref();`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let exited = false,
      text = '';
    observed.child.once('exit', () => {
      exited = true;
    });
    observed.child.stdout.on('data', (chunk) => {
      text += chunk;
    });
    try {
      const result = await waitClose(observed);
      assert.equal(result.code, 0);
      assert.equal(exited, true);
      assert.equal(text, 'tail\n');
    } finally {
      await stopObserved(observed);
    }
  }
);

test('spawn errors are observed and reaped', async () => {
  const observed = spawnObserved('/missing-commanderd-bench-test-executable', [], {
    stdio: 'pipe',
  });
  await assert.rejects(waitClose(observed), { code: 'ENOENT' });
  await stopObserved(observed);
  assert.equal(observed.closed, true);
});

test('ready timeout removes its listeners before cleanup', async () => {
  const observed = spawnObserved(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'pipe',
  });
  try {
    await assert.rejects(readReady(observed, 30), /ready timed out/);
    assert.equal(observed.child.stdout.listenerCount('data'), 0);
    assert.equal(observed.child.listenerCount('error'), 1); // lifecycle observer only
    assert.equal(observed.child.listenerCount('close'), 1);
  } finally {
    await stopObserved(observed);
  }
  assert.equal(observed.closed, true);
});

test('shutdown escalates to SIGKILL and awaits close', { timeout: 10_000 }, async () => {
  const observed = spawnObserved(
    process.execPath,
    [
      '-e',
      'process.on("SIGTERM", () => {}); process.stdout.write("{\\"event\\":\\"ready\\"}\\n"); setInterval(() => {}, 1000)',
    ],
    { stdio: 'pipe' }
  );
  try {
    assert.equal((await readReady(observed)).event, 'ready');
    await stopObserved(observed, 30);
    assert.equal(observed.closed, true);
    assert.equal((await observed.done).signal, 'SIGKILL');
  } finally {
    await stopObserved(observed);
  }
});

test(
  'run-json drains output and excludes state cleanup from elapsed time',
  { timeout: 10_000 },
  async (t) => {
    const dir = fixture(t);
    const binary = path.join(dir, 'commanderd');
    fs.writeFileSync(
      binary,
      `#!${process.execPath}\nprocess.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(JSON.stringify({padding:'x'.repeat(256*1024),snapshot:{exit_code:0,state:'exited'}}), () => process.exit(0)); });\n`,
      { mode: 0o700 }
    );
    let state;
    const start = performance.now();
    const result = await runTrueCommander(binary, {
      removeState: (name, opts) => {
        state = name;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
        fs.rmSync(name, opts);
      },
    });
    const wall = performance.now() - start;
    assert.equal(result.ok, true);
    assert.ok(
      wall - result.ms >= 110,
      `cleanup leaked into sample: wall=${wall}, sample=${result.ms}`
    );
    assert.equal(fs.existsSync(state), false);
  }
);

test('failed and partial reports cannot replace a valid baseline', (t) => {
  const dir = fixture(t),
    dest = path.join(dir, 'baseline.json');
  fs.writeFileSync(dest, 'keep');
  const failure = completeReport();
  failure.errors.push('sample failed');
  assert.throws(() => writeBaseline(failure, dest), /without errors/);
  const partial = completeReport();
  partial.run_bin_true.commanderd_ms = { n: 4, min: 1, median: 2, max: 3 };
  assert.throws(() => writeBaseline(partial, dest), /incomplete/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
  writeBaseline(completeReport(), dest);
  assert.equal(JSON.parse(fs.readFileSync(dest, 'utf8')).schema_version, 2);
  assert.deepEqual(fs.readdirSync(dir), ['baseline.json']);
});

test('CLI validates flags before measuring and preserves baseline on failure', async (t) => {
  const dir = fixture(t),
    dest = path.join(dir, 'baseline.json');
  fs.writeFileSync(dest, 'keep');
  let calls = 0;
  const options = {
    measureReport: async () => {
      calls += 1;
      const report = completeReport();
      report.errors.push('inconclusive');
      return report;
    },
    emit: () => undefined,
  };
  for (const args of [
    ['--write'],
    ['--write', ''],
    ['--bad'],
    ['--write', '--other'],
    ['--write', dest, 'extra'],
  ])
    await assert.rejects(runCli(args, options), /usage/);
  assert.equal(calls, 0);
  assert.equal(await runCli(['--write', dest], options), 1);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
});
