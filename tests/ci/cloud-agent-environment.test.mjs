import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const envPath = path.join(ROOT, ".cursor/environment.json");
const installPath = path.join(ROOT, "scripts/cloud-agent-install.sh");
const doctorPath = path.join(ROOT, "scripts/cloud-agent-doctor.mjs");

const config = JSON.parse(fs.readFileSync(envPath, "utf8"));
const install = fs.readFileSync(installPath, "utf8");

test("Cursor environment is repo-managed and boots the native gateway loopback-only", () => {
  assert.equal(config.install, "bash scripts/cloud-agent-install.sh");
  assert.deepEqual(config.ports, [{ name: "commander-gateway", port: 18791 }]);
  assert.equal(config.terminals?.length, 1);
  const terminal = config.terminals[0];
  assert.equal(terminal.name, "commander-gateway");
  assert.match(terminal.command, /COMMANDER_HOST=127\.0\.0\.1/);
  assert.match(terminal.command, /COMMANDER_PORT=18791/);
  assert.match(
    terminal.command,
    /COMMANDER_DEVICE_ID="dev-cloud-\$\(hostname\)"/
  );
  assert.match(
    terminal.command,
    /COMMANDER_COMMANDERD_BIN="\$PWD\/target\/release\/commanderd"/
  );
  assert.doesNotMatch(terminal.command, /0\.0\.0\.0/);
});

test("Cloud install stays on Node 22 and fails closed if sanitized PATH lacks FTS5", () => {
  assert.doesNotMatch(install, /nvm install --lts/);
  assert.match(install, /nvm install 22/);
  assert.match(install, /sanitized_node_has_fts5/);
  assert.match(install, /ERROR: sanitized subprocess PATH node .*SQLite FTS5/);
});

test("Cloud install runs a first-party doctor after preparing the native binary", () => {
  assert.equal(fs.existsSync(doctorPath), true);
  assert.match(install, /node scripts\/cloud-agent-doctor\.mjs --build/);
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "package.json"), "utf8")
  );
  assert.equal(
    pkg.scripts?.["doctor:cloud-agent"],
    "node scripts/cloud-agent-doctor.mjs --build"
  );
});

test("Project MCP config registers the Commander gateway and Desktop Commander servers", () => {
  const mcp = JSON.parse(
    fs.readFileSync(path.join(ROOT, ".cursor/mcp.json"), "utf8")
  );
  const servers = mcp.mcpServers ?? {};
  // First-party Commander gateway over the loopback Streamable-HTTP endpoint.
  assert.equal(
    servers["chefgroep-commander"]?.url,
    "http://127.0.0.1:18791/mcp"
  );
  assert.match(
    servers["chefgroep-commander"]?.headers?.Authorization ?? "",
    /Bearer \$\{env:COMMANDER_MCP_TOKEN\}/
  );
  // Donor Desktop Commander (in-VM stdio) and its hosted remote endpoint.
  assert.equal(servers["desktop-commander"]?.command, "npx");
  assert.ok(
    servers["desktop-commander"]?.args?.includes(
      "@wonderwhy-er/desktop-commander@latest"
    )
  );
  assert.equal(
    servers["remote-desktop-commander"]?.url,
    "https://mcp.desktopcommander.app/mcp"
  );
  // No secret values are committed; auth is env-interpolated only.
  const raw = fs.readFileSync(path.join(ROOT, ".cursor/mcp.json"), "utf8");
  assert.doesNotMatch(raw, /Bearer\s+[A-Za-z0-9._-]{16,}/);
});

test("Gateway terminal wires opt-in bearer auth from COMMANDER_MCP_TOKEN", () => {
  const command = config.terminals?.[0]?.command ?? "";
  // Auth stays off by default (loopback) and turns on only when the secret is present.
  assert.match(command, /COMMANDER_MCP_TOKEN/);
  assert.match(
    command,
    /COMMANDER_BEARER_TOKEN_FILE="\$HOME\/\.commander\/gateway\.token"/
  );
});
