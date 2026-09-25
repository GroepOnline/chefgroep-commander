import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'EPERM') return true;
    return false;
  }
}

test('artifact build children die when the calling process exits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-deps-lifetime-'));
  const readyFile = path.join(dir, 'ready');
  const sleepPidFile = path.join(dir, 'sleep.pid');
  const bashPidFile = path.join(dir, 'bash.pid');
  const helper = path.join(root, 'scripts/runtime-deps.sh');
  const script = `
    set -euo pipefail
    # shellcheck source=scripts/runtime-deps.sh
    source ${JSON.stringify(helper)}
    commander_adopt_parent_lifetime
    sleep 60 &
    echo $! > ${JSON.stringify(sleepPidFile)}
    echo ready > ${JSON.stringify(readyFile)}
    wait
  `;
  const parent = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { spawn } from 'node:child_process';
    import fs from 'node:fs';
    const bash = spawn('bash', ['-c', process.argv[1]], { stdio: 'ignore' });
    fs.writeFileSync(process.argv[4], String(bash.pid));
    const ready = process.argv[2];
    for (let i = 0; i < 50 && !fs.existsSync(ready); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!fs.existsSync(ready)) process.exit(2);
    process.exit(0);
  `, script, readyFile, sleepPidFile, bashPidFile], { stdio: 'inherit' });

  const parentExit = await new Promise((resolve) => parent.once('exit', resolve));
  assert.equal(parentExit, 0);
  const bashPid = Number(fs.readFileSync(bashPidFile, 'utf8'));
  const sleepPid = Number(fs.readFileSync(sleepPidFile, 'utf8'));
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && (alive(bashPid) || alive(sleepPid))) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(alive(sleepPid), false, 'sleep outlived the caller');
  assert.equal(alive(bashPid), false, 'bash outlived the caller');
  fs.rmSync(dir, { recursive: true, force: true });
});
