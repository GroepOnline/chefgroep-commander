import { SailSandboxProvider } from './sail.js';
import { TargetFabric } from './fabric.js';
import { TargetPolicyError } from './provider.js';

export async function createSailTargetFabric({
  env = process.env,
  loadSdk = () => import('@sailresearch/sdk'),
  repositoryPolicy = null,
} = {}) {
  if (env.COMMANDER_SAIL_TARGETS !== '1') {
    throw new TargetPolicyError('COMMANDER_SAIL_TARGETS=1 is required');
  }
  if (typeof env.SAIL_API_KEY !== 'string' || !env.SAIL_API_KEY.trim()) {
    throw new TargetPolicyError('SAIL_API_KEY missing from Commander service environment');
  }
  if (typeof env.COMMANDER_SAIL_APP !== 'string' || !env.COMMANDER_SAIL_APP.trim()) {
    throw new TargetPolicyError('COMMANDER_SAIL_APP missing from Commander service environment');
  }
  const sdk = await loadSdk();
  return new TargetFabric({
    providers: [new SailSandboxProvider({
      sdk, app: env.COMMANDER_SAIL_APP, apiKey: env.SAIL_API_KEY,
    })],
    repositoryPolicy,
  });
}
