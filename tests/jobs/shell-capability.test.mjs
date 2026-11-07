import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { invocationRequiresShellCapability } from '../../packages/jobs/src/supervisor.js';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

// These operands either select a shell or leave a known wrapper's dispatch
// dependent on reparsing/input. None may launch without process.shell.
const wrapperShellCases = [
  // uutils env reparses split-string options after legacy - and assignments.
  ['env', ['-', '-S', 'sh -c true']],
  ['env', ['-', '-Ssh -c true']],
  ['env', ['-', '--split-string=sh -c true']],
  ['env', ['-', '-vS', 'sh -c true']],
  ['env', ['FOO=bar', '-S', 'sh -c true']],
  ['env', ['FOO=bar', '--split-string=sh -c true']],
  ['env', ['-', 'FOO=bar', '-S', 'sh -c true']],
  ['env', ['--split-string=sh -c true']],
  ['env', ['-S', '"sh" -c true']],
  ['env', ['-S', "'sh' -c true"]],
  ['env', ['-Ssh -c true']],
  ['env', ['-iS', '${SHELL} -c true']],
  ['env', ['--argv0=sh', 'busybox']],
  ['env', ['-ash', 'busybox']],
  ['env', ['-uFOO', 'sh', '-c', 'true']],
  ['env', ['-vuFOO', 'sh', '-c', 'true']],
  ['env', ['--unset=FOO', 'sh', '-c', 'true']],
  ['env', ['--', 'FOO=bar', 'sh', '-c', 'true']],
  ['env', ['-', 'sh', '-c', 'true']],
  ['env', ['non-shell-name=value', 'sh', '-c', 'true']],
  ['sudo', ['-ns', 'printf', 'denied']],
  ['sudo', ['-iu', 'root', 'printf', 'denied']],
  ['sudo', ['-si']], // Mutually invalid modes are still shell intent.
  ['sudo', []], // A bare sudo implies the target user's shell.
  ['sudo', ['-n']],
  ['sudo', ['FOO=bar', '-ns', 'printf', 'denied']],
  ['sudo', ['FOO=bar', '-uroot', 'sh', '-c', 'true']],
  ['xargs', ['-l', 'sh', '-c', 'true']],
  ['xargs', ['-l1', 'sh', '-c', 'true']],
  ['xargs', ['--max-lines', 'sh']],
  ['xargs', ['--max-lines=1', 'sh', '-c', 'true']],
  ['xargs', ['-e', 'sh', '-c', 'true']],
  ['xargs', ['--eof', 'sh', '-c', 'true']],
  ['xargs', ['-i', 'sh', '-c', 'true']],
  ['xargs', ['-I', '{}', '{}']],
  ['xargs', ['--replace={}', 'env', '{}']],
  ['xargs', ['env']],
  ['xargs', ['env', 'FOO=bar']],
  ['xargs', ['env', '-u', 'FOO']],
  ['xargs', ['busybox']],
  ['xargs', ['nice']],
  ['xargs', ['timeout', '5']],
  ['xargs', ['xargs']],
  ['timeout', ['-k1', '-sTERM', '5', 'sh', '-c', 'true']],
  ['nice', ['-n5', 'sh', '-c', 'true']],
  ['setsid', ['-fw', 'sh', '-c', 'true']],
  ['env', ['--future-option', 'printf', 'sh']],
  ['nohup', ['--future-option', 'printf', 'sh']],
  ['timeout', ['--future-option', '5', 'printf', 'sh']],
  ['nice', ['--future-option', 'printf', 'sh']],
  ['setsid', ['--future-option', 'printf', 'sh']],
  ['sudo', ['--future-option', 'printf', 'sh']],
  ['xargs', ['--future-option', 'printf', 'sh']],
  ['busybox', ['--future-option', 'printf', 'sh']],
  ['env', ['-u']],
  ['timeout', ['-s']],
  ['nice', ['-n']],
  ['sudo', ['-u']],
  ['xargs', ['-n']],
];

async function withJob({ trusted = false, capabilities = [], ...supervisorOpts } = {}, fn) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-shell-policy-'));
  const device_id = newId('dev');
  const makePolicy = trusted ? Policy.trusted : Policy.sandboxed;
  const policy = makePolicy({ allowedDirectories: [cwd], capabilities });
  const supervisor = new JobSupervisor({ device_id, policy, ...supervisorOpts });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    await fn({ supervisor, session, device_id });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('direct supervisor command-string is denied without process.shell', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          command: 'printf denied',
          shell: '/bin/sh',
          timeoutMs: 5000,
        }),
      (error) => error instanceof PolicyDeniedError && /process.shell/.test(error.message)
    );
    assert.equal(supervisor.jobs.size, 0, 'denied request must never spawn a job');
  });
});

test('argv-mode shell intent requires the dedicated process.shell grant', async () => {
  // Trusted class grants process.exec by default but explicitly NOT
  // process.shell; /bin/sh -c must not bypass the exec/shell split (CGC-2).
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable: '/bin/sh',
          args: ['-c', 'printf bypass'],
        }),
      (error) => error instanceof PolicyDeniedError && /process\.shell/.test(error.message)
    );
    assert.throws(
      () =>
        supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable: '/usr/bin/env',
          args: ['bash', '-lc', 'printf bypass'],
        }),
      (error) => error instanceof PolicyDeniedError && /process\.shell/.test(error.message)
    );
    // prepareExec does not spawn; direct spawnSync is tested separately below.
    // Non-shell argv execution stays permitted under the same policy.
    supervisor.prepareExec({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-p', '2 + 3'],
    });
  });
});

test('sandboxed exec is denied when the backend cannot enforce OS isolation', async () => {
  await withJob({ capabilities: ['process.shell'] }, async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-p', '2 + 3'],
          timeoutMs: 5000,
        }),
      (error) =>
        error instanceof PolicyDeniedError &&
        /process\.exec:sandboxed/.test(error.message) &&
        /restrictions/.test(error.message)
    );
    assert.equal(supervisor.jobs.size, 0, 'denied sandboxed request must never spawn a job');
    assert.throws(
      () =>
        supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-p', '1'],
        }),
      (error) =>
        error instanceof PolicyDeniedError && /process\.exec:sandboxed/.test(error.message),
      'prepareExec must deny before the native backend is invoked'
    );
    assert.throws(
      () =>
        supervisor.prepareRun({
          device_id,
          session_id: session.session_id,
          command: 'printf denied',
        }),
      (error) => error instanceof PolicyDeniedError,
      'prepareRun must deny before the native backend is invoked'
    );
  });
});

test('sandboxed denial reports the missing process.exec grant, not the backend gap', async () => {
  await withJob({}, async ({ supervisor, session, device_id }) => {
    const noExec = new Policy({
      class: 'sandboxed',
      allowedDirectories: [],
      capabilities: ['process.shell'],
    });
    assert.throws(
      () =>
        supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-p', '1'],
          policy: noExec,
        }),
      (error) =>
        error instanceof PolicyDeniedError &&
        /denied process\.exec:sandboxed for principal/.test(error.message) &&
        !/restrictions/.test(error.message),
      'a policy that never granted process.exec must fail on the capability check'
    );
    assert.equal(supervisor.jobs.size, 0);
  });
});

test('argv execution stays permitted under the ambient trusted class', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-p', '2 + 3'],
      timeoutMs: 5000,
    });
    assert.equal(result.stdout.trim(), '5');
  });
});

test('os-sandbox declaration is not enforcement for delegated commanderd', async () => {
  await withJob({ execConfinement: 'os-sandbox' }, async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-p', '1'],
        }),
      (error) =>
        error instanceof PolicyDeniedError && /process\.exec:sandboxed/.test(error.message),
      'the unimplemented native OS sandbox must deny before commanderd spawn'
    );
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-p', '2 + 3'],
          timeoutMs: 5000,
        }),
      (error) => error instanceof PolicyDeniedError && /process\.exec:sandboxed/.test(error.message)
    );
    assert.equal(supervisor.jobs.size, 0);
  });
});

test('trusted execution can still prepare delegated argv', async () => {
  await withJob(
    { trusted: true, execConfinement: 'os-sandbox' },
    async ({ supervisor, session, device_id }) => {
      const prepared = supervisor.prepareExec({
        device_id,
        session_id: session.session_id,
        executable: process.execPath,
        args: ['-p', '1'],
      });
      assert.equal(prepared.executable, process.execPath);
      assert.deepEqual(prepared.args, ['-p', '1']);
    }
  );
});

test('explicit process.shell capability permits a command-string under trusted class', async () => {
  await withJob(
    { trusted: true, capabilities: ['process.shell'] },
    async ({ supervisor, session, device_id }) => {
      const { result } = await supervisor.run({
        device_id,
        session_id: session.session_id,
        command: 'printf allowed',
        shell: '/bin/sh',
        timeoutMs: 5000,
      });
      assert.equal(result.stdout.trim(), 'allowed');
    }
  );
});

test('malformed stdin never launches a process', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    assert.throws(
      () =>
        supervisor.run({
          device_id,
          session_id: session.session_id,
          executable: process.execPath,
          args: ['-e', 'process.exit(0)'],
          stdin: { unexpected: true },
          timeoutMs: 5000,
        }),
      /stdin must be a string/
    );
    assert.equal(supervisor.jobs.size, 0, 'invalid stdin must not spawn a child');
  });
});

test('direct spawnSync rejects shell argv before job registration', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    for (const [executable, args] of [
      ['/bin/sh', ['-c', 'printf denied']],
      ['/usr/bin/env', ['bash', '-lc', 'printf denied']],
      ['/usr/bin/nohup', ['sh', '-c', 'printf denied']],
      ['/usr/bin/timeout', ['5', 'sh', '-c', 'printf denied']],
    ]) {
      assert.throws(
        () =>
          supervisor.spawnSync({
            device_id,
            session_id: session.session_id,
            executable,
            args,
            timeoutMs: 5000,
          }),
        (error) => error instanceof PolicyDeniedError && /process\.shell/.test(error.message),
        `direct spawnSync must deny ${executable} ${args.join(' ')}`
      );
      assert.equal(supervisor.jobs.size, 0, 'denied execution must not register a job');
    }
  });
});

test('known wrapper dispatch cannot bypass either supervisor entry point', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    for (const [executable, args] of wrapperShellCases) {
      // prepareExec performs no spawning. Check it first so a failing
      // regression never runs an ambiguous wrapper in the test process.
      for (const method of ['prepareExec', 'spawnSync']) {
        assert.throws(
          () =>
            supervisor[method]({
              device_id,
              session_id: session.session_id,
              executable,
              args,
              timeoutMs: 5000,
            }),
          (error) => error instanceof PolicyDeniedError && /process\.shell/.test(error.message),
          `${method} must deny ${executable} ${JSON.stringify(args)}`
        );
        assert.equal(supervisor.jobs.size, 0, 'denied wrapper must not register a job');
      }
    }
  });
});

test('ambiguous wrapper argv requires an explicit process.shell grant', () => {
  for (const [executable, args] of wrapperShellCases) {
    assert.equal(
      invocationRequiresShellCapability(executable, args),
      true,
      `${executable} ${JSON.stringify(args)}`
    );
  }
  assert.equal(
    invocationRequiresShellCapability('env', ['-S', 'printf safe']),
    true,
    'split-string reparsing requires the capability even for a benign example'
  );
});

test('shell classification covers supported Windows shells and command wrappers', () => {
  const shellCases = [
    ['cmd.exe', ['/c', 'echo denied']],
    ['powershell.exe', ['-Command', 'echo denied']],
    ['pwsh', ['-Command', 'echo denied']],
    ['env', ['FOO=bar', 'sh', '-c', 'echo denied']],
    ['env', ['-S', 'bash -lc "echo denied"']],
    ['busybox', ['sh', '-c', 'echo denied']],
    ['nohup', ['sh', '-c', 'echo denied']],
    ['timeout', ['-s', 'TERM', '5', 'sh', '-c', 'echo denied']],
    ['nice', ['-n', '5', 'sh', '-c', 'echo denied']],
    ['setsid', ['sh', '-c', 'echo denied']],
    ['sudo', ['-u', 'root', 'sh', '-c', 'echo denied']],
    ['xargs', ['-n', '1', 'sh', '-c', 'echo denied']],
    ['env', ['nohup', 'sh', '-c', 'echo denied']],
  ];
  for (const [command, args] of shellCases) {
    assert.equal(
      invocationRequiresShellCapability(command, args),
      true,
      `${command}: ${args.join(' ')}`
    );
  }
  const normalCases = [
    ['env', ['-', 'printf', 'sh']],
    ['env', ['FOO=bar', 'printf', '-S', 'sh']],
    ['env', ['--', 'printf', '--split-string=sh -c true']],
    ['env', ['printf', 'sh']],
    ['env', ['-u', 'sh', 'printf', 'sh']],
    ['env', ['-ush', 'printf', 'sh']],
    ['env', ['--unset=sh', 'printf', 'sh']],
    ['env', ['-vuFOO', 'printf', 'sh']],
    ['env', ['--ignore-signal', 'printf', 'sh']],
    ['env', ['--ignore-signal=INT', 'printf', 'sh']],
    ['env', ['--', 'FOO=bar', 'printf', 'sh']],
    ['env', ['FOO=bar', '--', 'sh']],
    ['busybox', ['echo', 'sh']],
    ['nohup', ['node', '-p', '2+3']],
    ['timeout', ['5', 'node', '-p', '2+3']],
    ['timeout', ['-k1', '--signal=TERM', '5', 'printf', 'sh']],
    ['nice', ['-n', '5', 'node', '-p', '2+3']],
    ['nice', ['-n5', 'printf', 'sh']],
    ['setsid', ['-fw', 'printf', 'sh']],
    ['xargs', ['-n', '1', 'echo', 'sh']],
    ['xargs', ['-l', 'printf', 'sh']],
    ['xargs', ['-l1', 'printf', 'sh']],
    ['xargs', ['--max-lines', 'printf', 'sh']],
    ['xargs', ['--max-lines=1', 'printf', 'sh']],
    ['xargs', ['-e', 'printf', 'sh']],
    ['xargs', ['--eof', 'printf', 'sh']],
    ['xargs', ['-E', 'sh', 'printf', 'sh']],
    ['xargs', ['-n1', 'env', 'printf', 'sh']],
    ['sudo', ['printf', '-s']],
    ['sudo', ['-u', 'sh', 'printf', 'sh']],
    ['sudo', ['-ush', 'printf', 'sh']],
    ['sudo', ['--user=sh', 'printf', 'sh']],
    ['sudo', ['FOO=bar', '-n', 'printf', '-s']],
    ['sudo', ['--', 'FOO=bar', 'sh']],
    ['env', []],
    ['nice', []],
    ['busybox', []],
    ['xargs', []],
    [process.execPath, ['-p', '2+3']],
  ];
  for (const [command, args] of normalCases) {
    assert.equal(
      invocationRequiresShellCapability(command, args),
      false,
      `${command}: ${args.join(' ')}`
    );
  }
});

test('every installed shell basename needs process.shell, not only POSIX sh and bash', () => {
  // An unlisted shell would let a trusted process.exec grant start an
  // interpreter (`rbash -c ...`, `mksh -c ...`) without process.shell.
  for (const shell of [
    '/bin/sh',
    '/bin/bash',
    '/bin/rbash',
    '/usr/bin/dash',
    '/bin/zsh',
    '/bin/ksh',
    '/bin/ksh93',
    '/bin/mksh',
    '/bin/ash',
    '/bin/hush',
    '/bin/yash',
    '/bin/posh',
    '/bin/csh',
    '/usr/bin/fish',
    'C:\\Windows\\System32\\cmd.exe',
    'powershell.exe',
    'pwsh',
  ]) {
    assert.equal(
      invocationRequiresShellCapability(shell, ['-c', 'echo denied']),
      true,
      `${shell} must require process.shell`
    );
  }
  // A path-only basename match must not claim an unrelated executable.
  for (const notShell of ['/usr/bin/ksh-wrapper', '/usr/bin/bashful', '/bin/sh.distrib']) {
    assert.equal(
      invocationRequiresShellCapability(notShell, ['-c', 'echo allowed']),
      false,
      `${notShell} is not a shell basename`
    );
  }
  // busybox dispatch reaches the same list through the wrapper parser.
  assert.equal(invocationRequiresShellCapability('busybox', ['hush', '-c', 'true']), true);
});

test('wrapper nesting stays bounded and shell grants still allow preparation', async () => {
  assert.equal(
    invocationRequiresShellCapability('env', [...Array(16).fill('env'), 'printf']),
    true
  );
  await withJob(
    { trusted: true, capabilities: ['process.shell'] },
    async ({ supervisor, session, device_id }) => {
      for (const [executable, args] of wrapperShellCases) {
        const prepared = supervisor.prepareExec({
          device_id,
          session_id: session.session_id,
          executable,
          args,
        });
        assert.equal(prepared.executable, executable);
        assert.deepEqual(prepared.args, args);
      }
    }
  );
});

test('trusted argv execution remains permitted by direct spawnSync', async () => {
  await withJob({ trusted: true }, async ({ supervisor, session, device_id }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-p', '2 + 3'],
      timeoutMs: 5000,
    });
    const result = await supervisor.waitFor(job);
    assert.equal(result.stdout.trim(), '5');
  });
});
