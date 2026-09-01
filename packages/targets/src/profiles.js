const PROFILES = {
  'agent-minimal': { resources: { cpu: 1, memory: 1, disk: 3 } },
  'agent-code': { resources: null },
  ci: { resources: { cpu: 2, memory: 4, disk: 8 } },
  infra: { resources: null },
  browser: { resources: null },
  full: { resources: null },
};

export const SANDBOX_PROFILE_NAMES = Object.freeze(Object.keys(PROFILES));
export const SANDBOX_PROFILES = Object.freeze(
  Object.fromEntries(Object.entries(PROFILES).map(([name, value]) => [name, Object.freeze(value)])),
);

export function sandboxProfile(name) {
  const profile = SANDBOX_PROFILES[name];
  if (!profile) throw new TypeError(`unknown sandbox profile: ${String(name)}`);
  return profile;
}
