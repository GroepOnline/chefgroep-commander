import { SandboxProvider, TargetPolicyError } from './provider.js';
import { sandboxProfile } from './profiles.js';

const CAPABILITIES = Object.freeze([
  'process.exec',
  'files.read',
  'files.write',
  'git',
  'lifecycle.start',
  'lifecycle.stop',
]);

function stateOf(sandbox) {
  const raw = String(sandbox?.state ?? 'unknown');
  return raw.includes('.') ? raw.split('.').at(-1).toLowerCase() : raw.toLowerCase();
}

function notFound(error) {
  const name = String(error?.name ?? '');
  const status = error?.statusCode ?? error?.status ?? error?.response?.status;
  return status === 404 || /notfound/i.test(name);
}

function providerRef(sandbox) {
  const id = String(sandbox?.id ?? '').trim();
  if (!id) throw new TypeError('Daytona sandbox has no id');
  return { id, name: sandbox?.name ?? null };
}

export class DaytonaSandboxProvider extends SandboxProvider {
  constructor({ client, target = 'eu', imageFactory, image = 'ubuntu:24.04' } = {}) {
    super('daytona');
    if (!client || typeof client.create !== 'function' || typeof client.get !== 'function') {
      throw new TypeError('Daytona provider requires an SDK-compatible client with get() and create()');
    }
    if (typeof imageFactory !== 'function') {
      throw new TypeError('Daytona provider requires imageFactory from the runtime SDK composition');
    }
    this.client = client;
    this.target = target;
    this.imageFactory = imageFactory;
    this.image = image;
  }

  async #get(ref) {
    return this.client.get(ref.id ?? ref.name);
  }

  async #getByName(name) {
    try {
      return await this.client.get(name);
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  }

  #result(sandbox, request, action) {
    const profile = sandboxProfile(request.profile);
    const resources = {
      cpu: sandbox.cpu ?? profile.resources?.cpu ?? null,
      memory: sandbox.memory ?? profile.resources?.memory ?? null,
      disk: sandbox.disk ?? profile.resources?.disk ?? null,
    };
    const desiredResources = profile.resources ? { ...profile.resources } : null;
    const profileMatch = desiredResources === null || Object.entries(desiredResources)
      .every(([key, value]) => resources[key] === value);
    return {
      name: sandbox.name ?? request.name,
      state: stateOf(sandbox),
      resources,
      desired_resources: desiredResources,
      capabilities: CAPABILITIES,
      provider_ref: providerRef(sandbox),
      evidence: {
        provider: 'daytona',
        target: this.target,
        action,
        request_id: request.request_id,
        profile_match: profileMatch,
      },
    };
  }

  async prepare(request) {
    const profile = sandboxProfile(request.profile);
    let sandbox = await this.#getByName(request.name);
    let action = 'reused';
    if (!sandbox) {
      const params = {
        name: request.name,
        image: this.imageFactory(this.image),
        labels: {
          ...request.labels,
          'chef.lifecycle': 'ephemeral',
          'chef.profile': request.profile,
          'chef.request_id': request.request_id,
        },
        autoStopInterval: Math.min(request.ttl_minutes, 60),
        autoDeleteInterval: -1,
      };
      if (profile.resources) params.resources = { ...profile.resources };
      sandbox = await this.client.create(params);
      action = 'created';
    }
    const state = stateOf(sandbox);
    if (!['started', 'running', 'creating'].includes(state)) {
      if (typeof sandbox.start !== 'function') throw new TypeError('Daytona sandbox does not expose start()');
      await sandbox.start();
      if (typeof sandbox.refreshData === 'function') await sandbox.refreshData();
      action = `${action}+started`;
    }
    if (request.disposable && typeof sandbox.setTtl === 'function') {
      await sandbox.setTtl(request.ttl_minutes);
    }
    return this.#result(sandbox, request, action);
  }

  async status(target) {
    const sandbox = await this.#get(target.provider_ref);
    if (typeof sandbox.refreshData === 'function') await sandbox.refreshData();
    return { state: stateOf(sandbox), provider_ref: providerRef(sandbox) };
  }

  async start(target) {
    const sandbox = await this.#get(target.provider_ref);
    await sandbox.start();
    return { state: 'started', provider_ref: providerRef(sandbox) };
  }

  async stop(target) {
    const sandbox = await this.#get(target.provider_ref);
    await sandbox.stop();
    return { state: 'stopped', provider_ref: providerRef(sandbox) };
  }

  async pause(target) {
    const sandbox = await this.#get(target.provider_ref);
    if (typeof sandbox.pause !== 'function') throw new TargetPolicyError('Daytona sandbox does not support pause');
    await sandbox.pause();
    return { state: 'paused', provider_ref: providerRef(sandbox) };
  }

  async resume(target) {
    return this.start(target);
  }

  async destroy(target) {
    const sandbox = await this.#get(target.provider_ref);
    if (typeof sandbox.delete === 'function') await sandbox.delete(60, true);
    else if (typeof this.client.delete === 'function') await this.client.delete(sandbox, 60, true);
    else throw new TypeError('Daytona SDK does not expose delete()');
    return { state: 'destroyed', provider_ref: providerRef(sandbox) };
  }

  async snapshot(target, { name }) {
    const sandbox = await this.#get(target.provider_ref);
    if (typeof sandbox.createSnapshot !== 'function') throw new TargetPolicyError('Daytona snapshot unsupported');
    await sandbox.createSnapshot(name);
    return { name, provider_ref: providerRef(sandbox) };
  }

  async fork(target, { name }) {
    const sandbox = await this.#get(target.provider_ref);
    if (typeof sandbox.fork !== 'function') throw new TargetPolicyError('Daytona fork unsupported');
    const forked = await sandbox.fork({ name });
    return { state: stateOf(forked), provider_ref: providerRef(forked), name: forked.name ?? name };
  }
}
