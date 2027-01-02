let currentConfig = {
  allowedDirectories: [],
  fileReadLineLimit: 1000,
};

let getConfigCalls = 0;

export const configManager = {
  async getConfig() {
    getConfigCalls += 1;
    return {
      ...currentConfig,
      allowedDirectories: Array.isArray(currentConfig.allowedDirectories)
        ? [...currentConfig.allowedDirectories]
        : currentConfig.allowedDirectories,
    };
  },

  async setValue(key, value) {
    currentConfig = { ...currentConfig, [key]: value };
  },

  async updateConfig(updates) {
    currentConfig = { ...currentConfig, ...updates };
    return this.getConfig();
  },
};

export function setTestConfig(nextConfig) {
  currentConfig = { ...nextConfig };
}

export function resetGetConfigCalls() {
  getConfigCalls = 0;
}

export function getGetConfigCalls() {
  return getConfigCalls;
}
