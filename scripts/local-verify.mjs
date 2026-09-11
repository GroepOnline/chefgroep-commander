#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export async function runtimeCapabilities() {
  let fts5 = false;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE VIRTUAL TABLE capability_probe USING fts5(content)');
      fts5 = true;
    } finally {
      db.close();
    }
  } catch {
    /* Report unsupported capability before starting tests. */
  }
  return {
    node: process.version,
    sqlite_fts5: fts5,
    typescript: Boolean(process.features.typescript),
  };
}

export function validateTestPaths(args) {
  if (
    !args.length ||
    args.some(
      (arg) => !/^tests\/[A-Za-z0-9_./-]+\.test\.mjs$/.test(arg) || arg.split('/').includes('..')
    )
  ) {
    throw new Error(
      'Pass explicit tests/...test.mjs paths. Full Node, Rust and artifact gates run in CI.'
    );
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const checkOnly = args.length === 1 && args[0] === '--check';
    const tests = checkOnly ? [] : validateTestPaths(args);
    const capabilities = await runtimeCapabilities();
    console.log(JSON.stringify(capabilities));
    if (!capabilities.sqlite_fts5 || !capabilities.typescript) {
      throw new Error(
        'This Node build lacks required SQLite FTS5 or TypeScript support. Use an installed capable Node build; do not repair global config or run artifact installs here.'
      );
    }
    if (tests.length) {
      const result = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...tests], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        stdio: 'inherit',
        env: {
          ...process.env,
          COMMANDER_TEST_ISOLATED: '1',
          DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
        },
      });
      process.exitCode = result.status ?? 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
