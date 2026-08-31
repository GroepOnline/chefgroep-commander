import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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

test("native artifact script validates binary presence and architecture", () => {
  const script = "scripts/build-native-release-artifact.sh";
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const result = run("bash", ["-n", script]);
  assert.equal(result.status, 0, `${script}: ${result.stderr}`);

  const source = fs.readFileSync(script, "utf8");
  assert.match(source, /commanderd/i);
  assert.match(source, /target.*release/i);
});

test("install-artifact.sh validates release manifest and checksums", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /release-manifest|SHA256SUMS/i);
  assert.match(source, /sha256sum.*-c/i);
});

test("install-artifact.sh creates atomic symlink activation", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /ln.*sfn|current.*symlink/i);
  assert.match(source, /mv.*current/i);
});

test("install-artifact.sh preserves existing env file", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /env.*exists|\[\[.*!.*-f.*env/i);
});

test("install-artifact.sh validates node version requirement", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /node.*version|NODE_MAJOR/i);
  assert.match(source, /node>=22/i);
});

test("rollback.sh follows current symlink for native releases", () => {
  const source = fs.readFileSync("deploy/linux/rollback.sh", "utf8");
  assert.match(source, /current.*symlink|readlink.*current/i);
});

test("install-artifact.sh sets previous symlink before activation", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /previous.*symlink|INSTALL_ROOT\/previous/i);
});

test("install-artifact.sh validates git sha from manifest", () => {
  const source = fs.readFileSync("deploy/linux/install-artifact.sh", "utf8");
  assert.match(source, /git.*sha|release.*git/i);
  assert.match(source, /EXPECTED_SHA/i);
});
