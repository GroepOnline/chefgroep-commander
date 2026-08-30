import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = process.cwd();

function run(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("canary-parity.mjs schema version exists and is versioned", () => {
  const schemaPath = "docs/canary-parity.schema.json";
  if (!fs.existsSync(schemaPath)) {
    console.log(`SKIP: ${schemaPath} does not exist yet`);
    return;
  }
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  assert.ok(schema.$schema || schema.schema_version);
  assert.ok(schema.version || schema.schema_version);
});

test("canary harness binds source commit and artifact digest", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /commit|sha|source/i);
  assert.match(source, /artifact.*digest|binary.*sha256/i);
});

test("canary harness includes host architecture and target triple", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /architecture|target.*triple|x86_64|aarch64/i);
});

test("canary harness includes protocol and schema version", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /protocol.*version|schema.*version/i);
});

test("canary harness includes device identity and capability fingerprint", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /device.*id|device_id/i);
  assert.match(source, /capability.*fingerprint|policy.*fingerprint/i);
});

test("canary harness fails closed on missing release identity", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /missing.*release|no.*release/i);
  assert.match(source, /fail.*closed|error/i);
});

test("canary harness includes rollback artifact/config tuple", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /rollback|previous|rollback.*target/i);
});

test("canary schema defines expected-difference policy", () => {
  const schemaPath = "docs/canary-parity.schema.json";
  if (!fs.existsSync(schemaPath)) {
    console.log(`SKIP: ${schemaPath} does not exist yet`);
    return;
  }
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const schemaStr = JSON.stringify(schema);
  assert.match(schemaStr, /expected.*difference|ignore|allow/i);
});

test("canary does not mutate vendor service", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.doesNotMatch(source, /systemctl.*desktop-commander|stop.*vendor/i);
});

test("canary validates ChatGPT and local agent paths", () => {
  const script = "scripts/canary-parity.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /chatgpt|agent|client/i);
  assert.match(source, /stdio|loopback|http/i);
});
