import { DaytonaSandboxProvider } from './daytona.js';
import { TargetFabric } from './fabric.js';

const DEFAULT_DAYTONA_API_URL = 'https://app.daytona.io/api';
const DEFAULT_DAYTONA_TARGET = 'eu';
const DAYTONA_KEY = /^dtn_[A-Za-z0-9]{64}$/;

export class DaytonaRuntimeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DaytonaRuntimeConfigError';
  }
}

function runtimeConfig(env) {
  if (String(env.COMMANDER_DAYTONA_TARGETS || '').trim() !== '1') {
    throw new DaytonaRuntimeConfigError('COMMANDER_DAYTONA_TARGETS=1 is required to enable Daytona targets');
  }
  const apiKey = String(env.DAYTONA_API_KEY || '').trim();
  if (!DAYTONA_KEY.test(apiKey)) {
    throw new DaytonaRuntimeConfigError('DAYTONA_API_KEY missing or invalid in Commander service environment');
  }
  const apiUrl = String(env.DAYTONA_API_URL || DEFAULT_DAYTONA_API_URL).trim().replace(/\/$/, '');
  if (!apiUrl.startsWith('https://')) {
    throw new DaytonaRuntimeConfigError('DAYTONA_API_URL must use https');
  }
  const target = String(env.DAYTONA_TARGET || DEFAULT_DAYTONA_TARGET).trim().toLowerCase();
  if (target !== 'eu') {
    throw new DaytonaRuntimeConfigError('DAYTONA_TARGET must be eu for ChefGroep company-control');
  }
  return { apiKey, apiUrl, target, otelEnabled: false };
}

export async function createDaytonaTargetFabric({
  env = process.env,
  loadSdk = () => import('@daytona/sdk'),
  image = 'ubuntu:24.04',
  grantBroker = null,
  artifactResolver = null,
  now = () => Date.now(),
} = {}) {
  const config = runtimeConfig(env);
  const sdk = await loadSdk();
  if (typeof sdk?.Daytona !== 'function' || typeof sdk?.Image?.base !== 'function') {
    throw new DaytonaRuntimeConfigError('@daytona/sdk must export Daytona and Image.base');
  }

  let client;
  try {
    client = new sdk.Daytona(config);
  } catch (error) {
    const errorName = String(error?.name || 'Error');
    throw new DaytonaRuntimeConfigError(`Daytona SDK initialization failed (${errorName})`);
  }
  const provider = new DaytonaSandboxProvider({
    client,
    target: config.target,
    image,
    imageFactory: (ref) => sdk.Image.base(ref),
    grantBroker,
    artifactResolver,
    now,
  });
  return new TargetFabric({ providers: [provider] });
}
