import assert from "node:assert/strict";
import test from "node:test";
import * as policy from "../../packages/policy/src/index.js";

test("device registry selects active healthy devices by role and capabilities", () => {
  assert.equal(typeof policy.DeviceRegistry, "function");
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: "dev_ui",
        lifecycle: "active",
        health: "healthy",
        roles: ["interactive"],
        priority: 20,
        capabilities: ["process.exec:trusted", "screen.capture"],
      },
      {
        device_id: "dev_build",
        lifecycle: "active",
        health: "healthy",
        roles: ["build"],
        priority: 10,
        capabilities: ["process.exec:trusted", "fs.write:/srv/commander"],
      },
      {
        device_id: "dev_cloud",
        lifecycle: "active",
        health: "offline",
        roles: ["build"],
        priority: 1,
        capabilities: ["process.exec:trusted"],
      },
    ],
  });
  assert.equal(
    registry.select({
      role: "build",
      requiredCapabilities: ["process.exec:trusted"],
    }).device_id,
    "dev_build"
  );
});

test("device registry excludes retired/revoked nodes and fails closed when no capability match exists", () => {
  assert.equal(typeof policy.DeviceRegistry, "function");
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: "dev_old",
        lifecycle: "retired",
        health: "healthy",
        roles: ["build"],
        capabilities: ["process.exec:trusted"],
      },
    ],
  });
  assert.throws(
    () =>
      registry.select({
        role: "build",
        requiredCapabilities: ["process.exec:trusted"],
      }),
    /no eligible device/i
  );
});

test("device registry distinguishes host health from RDC adapter health", () => {
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: "dev_cloud",
        lifecycle: "active",
        health: "healthy",
        roles: ["build"],
        priority: 1,
        capabilities: ["process.exec:trusted"],
        adapters: { rdc: { health: "offline", credential_state: "valid" } },
      },
      {
        device_id: "dev_build",
        lifecycle: "active",
        health: "healthy",
        roles: ["build"],
        priority: 10,
        capabilities: ["process.exec:trusted"],
        adapters: { rdc: { health: "healthy", credential_state: "valid" } },
      },
    ],
  });
  const selected = registry.select({
    role: "build",
    adapter: "rdc",
    requiredCapabilities: ["process.exec:trusted"],
  });
  assert.equal(selected.device_id, "dev_build");
});


test("device inventory parser is optional but fail-closes malformed adapter state", () => {
  assert.equal(policy.parseDeviceInventory(""), null);
  const registry = policy.parseDeviceInventory(JSON.stringify({ devices: [{
    device_id: "dev_build",
    lifecycle: "active",
    health: "healthy",
    adapters: { rdc: { health: "healthy", credential_state: "valid" } },
  }] }));
  assert.equal(registry.get("dev_build").adapters.rdc.credential_state, "valid");
  assert.throws(
    () => policy.parseDeviceInventory(JSON.stringify([{ device_id: "dev_bad", adapters: { rdc: { health: "healthy", credential_state: "forever" } } }])),
    /invalid adapter credential state/,
  );
});

test("assertEligible reports lifecycle and adapter health as separate fail-closed inputs", () => {
  const registry = new policy.DeviceRegistry({ devices: [
    { device_id: "dev_maint", lifecycle: "maintenance", health: "healthy", adapters: { rdc: { health: "healthy", credential_state: "valid" } } },
    { device_id: "dev_agent_down", lifecycle: "active", health: "healthy", adapters: { rdc: { health: "offline", credential_state: "valid" } } },
  ] });
  assert.throws(() => registry.assertEligible("dev_maint", { adapter: "rdc" }), /lifecycle_maintenance/);
  assert.throws(() => registry.assertEligible("dev_agent_down", { adapter: "rdc" }), /adapter_offline/);
});

test("device inventory rejects coerced collection and priority shapes", () => {
  for (const device of [
    { device_id: "dev_bad_roles", roles: "build" },
    { device_id: "dev_bad_caps", capabilities: "process.exec" },
    { device_id: "dev_bad_roots", allowed_roots: "/srv" },
    { device_id: "dev_bad_adapters", adapters: [] },
    { device_id: "dev_bad_priority", priority: "10" },
  ]) {
    assert.throws(
      () => new policy.DeviceRegistry({ devices: [device] }),
      /device (roles|capabilities|allowed_roots|adapters|priority)/,
    );
  }
});

test("device registry rejects a non-array requiredCapabilities query", () => {
  const registry = new policy.DeviceRegistry({ devices: [
    { device_id: "dev_build", lifecycle: "active", health: "healthy" },
  ] });
  assert.throws(
    () => registry.check("dev_build", { requiredCapabilities: "process.exec" }),
    /requiredCapabilities must be an array/,
  );
});

test("device inventory rejects coerced device ids and unsafe adapter names", () => {
  assert.throws(
    () => new policy.DeviceRegistry({ devices: [{ device_id: 42 }] }),
    /device_id must be a non-empty string/,
  );
  assert.throws(
    () => policy.parseDeviceInventory('{"devices":[{"device_id":"dev_build","adapters":{"__proto__":{"health":"healthy","credential_state":"valid"}}}]}'),
    /invalid adapter name/,
  );
});
