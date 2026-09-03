import assert from "node:assert/strict";
import test from "node:test";
import { AuditStore } from "../../packages/audit/src/index.js";

test("audit store persists queryable adapter execution metadata without raw commands", () => {
  const store = new AuditStore();
  try {
    assert.equal(typeof store.appendExecution, "function");
    assert.equal(typeof store.listExecutions, "function");
    const result = store.appendExecution({
      device_id: "dev_build",
      session_id: "ses_1",
      job_id: "job_1",
      principal: "chatgpt:test",
      adapter: "rdc",
      correlation_id: "run_123",
      intent: "test Commander",
      repo: "GroepOnline/chefgroep-commander",
      cwd: "/srv/commander/worktree",
      duration_ms: 431,
      status: "exited",
      command: "npm test",
      capabilities: ["process.exec:trusted"],
    });
    assert.match(result.audit_id, /^aud_/);
    const rows = store.listExecutions({
      adapter: "rdc",
      repo: "GroepOnline/chefgroep-commander",
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].correlation_id, "run_123");
    assert.equal(rows[0].command_sha256.length, 64);
    assert.equal(JSON.stringify(rows[0]).includes("npm test"), false);
    assert.equal(store.verifyChain().count, 1);
  } finally {
    store.close();
  }
});

test("execution queries filter before limit and counts are exact", () => {
  const store = new AuditStore();
  try {
    store.appendExecution({
      device_id: "dev_build",
      session_id: "s1",
      job_id: "j1",
      adapter: "rdc",
      repo: "Commander",
      command: "true",
    });
    store.appendExecution({
      device_id: "dev_build",
      session_id: "s2",
      job_id: "j2",
      adapter: "ssh",
      repo: "Other",
      command: "true",
    });
    assert.equal(store.listExecutions({ adapter: "rdc", limit: 1 }).length, 1);
    assert.equal(store.countExecutions({ adapter: "rdc" }), 1);
    assert.equal(store.countExecutions({ device_id: "dev_build" }), 2);
  } finally {
    store.close();
  }
});

test("execution filters use dedicated indexes instead of scanning the full audit chain", () => {
  const store = new AuditStore();
  try {
    const adapterFilter = store._executionWhere({ adapter: 'rdc' });
    const adapterPlan = store.db.prepare(
      `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM events WHERE ${adapterFilter.where}`,
    ).all(...adapterFilter.params).map((row) => row.detail).join('\n');
    const deviceFilter = store._executionWhere({ device_id: 'dev_build' });
    const devicePlan = store.db.prepare(
      `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM events WHERE ${deviceFilter.where}`,
    ).all(...deviceFilter.params).map((row) => row.detail).join('\n');
    assert.match(adapterPlan, /events_execution_adapter_idx/);
    assert.match(devicePlan, /events_type_device_idx/);
  } finally {
    store.close();
  }
});
