import { normalizePrepareRequest, TargetPolicyError, UnsupportedTargetProviderError } from './provider.js';

export class TargetFabric {
  #providers = new Map();
  #repositoryPolicy = null;

  constructor({ providers = [], repositoryPolicy = null } = {}) {
    this.#repositoryPolicy = repositoryPolicy;
    for (const provider of providers) this.register(provider);
  }

  register(provider) {
    if (!provider?.id || typeof provider.prepare !== 'function') {
      throw new TypeError('provider must expose id and prepare()');
    }
    if (this.#providers.has(provider.id)) throw new TypeError(`duplicate provider: ${provider.id}`);
    this.#providers.set(provider.id, provider);
    return this;
  }

  provider(id) {
    const provider = this.#providers.get(id);
    if (!provider) throw new UnsupportedTargetProviderError(id);
    return provider;
  }

  async prepare(input) {
    const request = normalizePrepareRequest(input, { repositoryPolicy: this.#repositoryPolicy });
    const provider = this.provider(request.provider);
    const prepared = await provider.prepare(request);
    if (!prepared?.provider_ref?.id) throw new TypeError('provider result must include provider_ref.id');
    return Object.freeze({
      target_id: `ephemeral:${request.provider}:${prepared.provider_ref.id}`,
      lifecycle: 'ephemeral',
      provider: request.provider,
      profile: request.profile,
      name: prepared.name ?? request.name,
      state: prepared.state ?? 'unknown',
      disposable: request.disposable,
      capabilities: Object.freeze([...(prepared.capabilities ?? [])]),
      resources: prepared.resources ?? null,
      desired_resources: prepared.desired_resources ?? null,
      workspace: prepared.workspace ?? request.workspace,
      bootstrap: prepared.bootstrap ?? null,
      desktop: prepared.desktop ?? null,
      provider_ref: Object.freeze({ ...prepared.provider_ref }),
      evidence: prepared.evidence ? Object.freeze({ ...prepared.evidence }) : Object.freeze({}),
    });
  }

  async status(target) { return this.provider(target.provider).status(target); }
  async start(target) { return this.provider(target.provider).start(target); }
  async stop(target) { return this.provider(target.provider).stop(target); }
  async pause(target) { return this.provider(target.provider).pause(target); }
  async resume(target) { return this.provider(target.provider).resume(target); }

  async destroy(target) {
    if (target.disposable !== true) throw new TargetPolicyError('destroy requires a disposable target');
    return this.provider(target.provider).destroy(target);
  }
}
