#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const version = process.env.FAKE_TUNNEL_VERSION || "0.0.13";
const stateDir =
  process.env.FAKE_TUNNEL_STATE_DIR ||
  path.join(process.env.TMPDIR || "/tmp", "fake-tunnel-state");
fs.mkdirSync(stateDir, { recursive: true });

function writeJson(file, value) {
  fs.writeFileSync(
    path.join(stateDir, file),
    `${JSON.stringify(value, null, 2)}\n`
  );
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, file), "utf8"));
  } catch {
    return null;
  }
}

function parseListen(raw) {
  const value = String(raw || "127.0.0.1:18792");
  const [host, port] = value.split(":");
  return { host, port: Number(port) };
}

function recordArgv() {
  writeJson("argv.json", {
    argv: process.argv.slice(1),
    env_keys: Object.keys(process.env).sort(),
    has_api_key_argv: process.argv.some((item) => /sk-[A-Za-z0-9]/.test(item)),
    health: process.env.HEALTH_LISTEN_ADDR || null,
    mcp: process.env.MCP_SERVER_URL || null,
  });
}

function startHealthServer() {
  recordArgv();
  const listen = parseListen(process.env.HEALTH_LISTEN_ADDR);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/healthz" || url.pathname === "/readyz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, path: url.pathname, pid: process.pid })
      );
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve, reject) => {
    server.listen(listen.port, listen.host, () => {
      writeJson("run.json", {
        pid: process.pid,
        listen,
        started_at: Date.now(),
      });
      resolve(server);
    });
    server.on("error", reject);
  });
}

async function runForeground() {
  // FAKE_TUNNEL_NO_HEALTH keeps the process running but never serves health, so
  // the supervisor's readiness poll must time out (used to exercise reconnect).
  const server = process.env.FAKE_TUNNEL_NO_HEALTH
    ? null
    : await startHealthServer();
  const shutdown = () => {
    if (server) server.close(() => process.exit(0));
    else process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (!server) {
    // Keep the event loop alive so the child stays up but unready.
    setInterval(() => {}, 60_000);
  }
  const crashAfter = Number(process.env.FAKE_TUNNEL_CRASH_AFTER_MS || 0);
  if (crashAfter > 0) {
    setTimeout(() => process.exit(2), crashAfter);
  }
}

function runtimesConnect(alias) {
  recordArgv();
  const child = spawn(process.execPath, [self, "run"], {
    env: process.env,
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  writeJson("managed.json", { alias, pid: child.pid, running: true });
  process.stdout.write(`${JSON.stringify({ alias, process_running: true })}\n`);
  process.exit(0);
}

function runtimesStatus(alias) {
  const managed = readJson("managed.json");
  const run = readJson("run.json");
  const running = Boolean(managed?.running && managed.pid);
  process.stdout.write(
    `${JSON.stringify({
      alias: alias || managed?.alias,
      process_running: running,
      healthy: Boolean(run),
      ready: Boolean(run),
    })}\n`
  );
}

function runtimesStop() {
  const managed = readJson("managed.json") || {};
  if (managed.pid) {
    try {
      process.kill(managed.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  writeJson("managed.json", { ...managed, running: false });
  process.exit(0);
}

const command = args[0];
if (args.includes("--version") || command === "--version") {
  process.stdout.write(`tunnel-client version ${version}\n`);
  process.exit(0);
}
if (command === "runtimes" && args[1] === "--help") {
  process.stdout.write("runtimes connect|status|stop\n");
  process.exit(0);
}
if (command === "runtimes" && args[1] === "connect") {
  runtimesConnect(args[2] || "default");
}
if (command === "runtimes" && args[1] === "status") {
  runtimesStatus(args[2]);
  process.exit(0);
}
if (command === "runtimes" && args[1] === "stop") {
  runtimesStop();
}
if (command === "run" || args.length === 0) {
  await runForeground();
} else if (
  command === "--help" ||
  (command === "run" && args.includes("--help"))
) {
  process.stdout.write("run | runtimes | --version\n");
} else if (command !== "run") {
  process.stderr.write(`unknown fake command: ${command}\n`);
  process.exit(2);
}
