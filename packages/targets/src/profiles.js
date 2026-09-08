const PROFILES = {
  'agent-minimal': { resources: { cpu: 1, memory: 1, disk: 3 } },
  'agent-code': { resources: null },
  ci: { resources: { cpu: 2, memory: 4, disk: 8 } },
  infra: { resources: null },
  // Daytona's official computer-use API starts Xvfb, Xfce, x11vnc, and
  // noVNC.  This profile is deliberately bounded and only becomes ready after
  // the provider proves that API and an installed browser are available.
  browser: {
    resources: { cpu: 2, memory: 4, disk: 8 },
    desktop: {
      maxTtlMinutes: 60,
      requiresBrowser: true,
      image: 'provider-default',
      access: 'daytona-dashboard-vnc',
      network: { public: false, domainAllowList: ['example.com', 'www.example.com', 'chefgroep.online', 'www.chefgroep.online'] },
    },
  },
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
