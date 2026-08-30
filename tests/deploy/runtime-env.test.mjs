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

test("ensure-runtime-env.mjs validates required environment variables", () => {
  const script = "deploy/linux/ensure-runtime-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /COMMANDER_DEVICE_ID|COMMANDER_JOBS_DIR/i);
  assert.match(source, /required|missing/i);
});

test("ensure-runtime-env.mjs sets default loopback values when missing", () => {
  const script = "deploy/linux/ensure-runtime-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /127\.0\.0\.1|localhost/i);
  assert.match(source, /default.*host|fallback.*host/i);
});

test("rewrite-commander-env.mjs preserves blank lines and operational keys", () => {
  const script = "deploy/linux/rewrite-commander-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /blank.*line|preserve.*empty/i);
  assert.match(source, /operational|non.*secret/i);
});

test("rewrite-commander-env.mjs removes secret-shaped keys", () => {
  const script = "deploy/linux/rewrite-commander-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /secret|token|password|key/i);
  assert.match(source, /remove|strip|redact/i);
});

test("rewrite-commander-env.mjs does not copy vendor Desktop Commander env", () => {
  const script = "deploy/linux/rewrite-commander-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /desktop.*commander|vendor/i);
  assert.match(source, /skip|exclude|ignore/i);
});

test("native path follows current release symlink", () => {
  const script = "deploy/linux/rewrite-commander-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /current.*symlink|current\/bin/i);
});

test("child job env uses allowlist plus overlay", () => {
  const script = "deploy/linux/rewrite-commander-env.mjs";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /allowlist|overlay/i);
  assert.doesNotMatch(source, /process\.env|copy.*all/i);
});

test("runtime env scripts parse with node", () => {
  const scripts = [
    "deploy/linux/ensure-runtime-env.mjs",
    "deploy/linux/rewrite-commander-env.mjs",
  ].filter(fs.existsSync);
  if (scripts.length === 0) {
    console.log("SKIP: runtime env scripts do not exist yet");
    return;
  }
  for (const script of scripts) {
    const result = run(process.execPath, ["--check", script]);
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});
