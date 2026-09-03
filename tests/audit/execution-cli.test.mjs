import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { AuditStore } from "../../packages/audit/src/index.js";

test("execution audit CLI returns exact filtered count plus recent metadata", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "commander-exec-cli-"));
  const db = path.join(dir, "audit.sqlite");
  const store = new AuditStore({ path: db });
  try {
    store.appendExecution({
      device_id: "dev_build",
      session_id: "s1",
      job_id: "j1",
      adapter: "rdc",
      repo: "Commander",
      command: "one",
    });
    store.appendExecution({
      device_id: "dev_build",
      session_id: "s2",
      job_id: "j2",
      adapter: "ssh",
      repo: "Commander",
      command: "two",
    });
  } finally {
    store.close();
  }
  try {
    const run = spawnSync(
      process.execPath,
      [
        "scripts/audit-executions.mjs",
        "--path",
        db,
        "--adapter",
        "rdc",
        "--repo",
        "Commander",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run.status, 0, run.stderr);
    const output = JSON.parse(run.stdout);
    assert.equal(output.count, 1);
    assert.equal(output.executions.length, 1);
    assert.equal(output.executions[0].adapter, "rdc");
    assert.equal(Object.hasOwn(output.executions[0], "command"), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test("execution audit CLI refuses a missing database instead of creating one", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "commander-exec-cli-missing-"));
  const db = path.join(dir, "missing.sqlite");
  try {
    const run = spawnSync(process.execPath, ["scripts/audit-executions.mjs", "--path", db], { encoding: "utf8" });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /does not exist/);
    await assert.rejects(() => fs.stat(db), /ENOENT/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
