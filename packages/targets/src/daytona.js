import { SandboxProvider, TargetPolicyError, TargetProvisionError } from './provider.js';
import { sandboxProfile } from './profiles.js';
import { requireGrantBroker, validateGitGrant } from './grants.js';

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
  constructor({ client, target = 'eu', imageFactory, image = 'ubuntu:24.04', grantBroker = null, now = () => Date.now() } = {}) {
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
    this.grantBroker = grantBroker;
    this.now = now;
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

  #result(sandbox, request, action, workspace = null) {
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
      workspace,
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

  async #leaseGitCredential(request, workspace) {
    if (!request.secret_refs.length) return null;
    if (request.secret_refs.length !== 1) {
      throw new TargetPolicyError('repository materialization accepts exactly one workload grant reference');
    }
    const broker = requireGrantBroker(this.grantBroker);
    const rawLease = await broker.lease(request.secret_refs, {
      provider: 'daytona',
      request_id: request.request_id,
      repository: workspace.repo_url,
      purpose: 'git.clone',
    });
    try {
      return validateGitGrant(rawLease, { now: this.now() });
    } catch (error) {
      if (rawLease?.lease_id) {
        try {
          await broker.release(rawLease.lease_id);
        } catch {
          throw new TargetPolicyError('invalid workload grant could not be released');
        }
      }
      throw error;
    }
  }

  async #prepareRepository(sandbox, workspace, request) {
    if (!sandbox.git || typeof sandbox.git.clone !== 'function') {
      throw new TypeError('Daytona sandbox does not expose git.clone()');
    }
    let exists = false;
    if (sandbox.fs && typeof sandbox.fs.getFileDetails === 'function') {
      try {
        await sandbox.fs.getFileDetails(workspace.path);
        exists = true;
      } catch (error) {
        if (!notFound(error)) throw error;
      }
    }
    if (exists) {
      if (typeof sandbox.git.remoteGet !== 'function') {
        throw new TargetPolicyError('existing workspace repository cannot be verified');
      }
      const remote = await sandbox.git.remoteGet(workspace.path, 'origin');
      const remoteUrl = String(remote?.url ?? remote?.fetchUrl ?? remote?.fetch_url ?? '').replace(/\.git$/, '');
      const expectedUrl = workspace.repo_url.replace(/\.git$/, '');
      if (remoteUrl !== expectedUrl) throw new TargetPolicyError('existing workspace origin does not match requested repository');
      if (workspace.branch) {
        if (typeof sandbox.git.status !== 'function') {
          throw new TargetPolicyError('existing workspace branch cannot be verified');
        }
        const status = await sandbox.git.status(workspace.path);
        const currentBranch = String(status?.currentBranch ?? status?.current_branch ?? '');
        if (currentBranch !== workspace.branch) {
          throw new TargetPolicyError('existing workspace branch does not match requested branch');
        }
      }
      return Object.freeze({
        path: workspace.path, mode: workspace.mode, prepared: true, action: 'repo-reused',
        repository: workspace.repo_url, branch: workspace.branch,
      });
    }

    const lease = await this.#leaseGitCredential(request, workspace);
    try {
      const git = lease?.git;
      await sandbox.git.clone(
        workspace.repo_url, workspace.path, workspace.branch ?? undefined, undefined,
        git?.username, git?.password, false, workspace.depth,
      );
    } finally {
      if (lease) {
        try {
          await this.grantBroker.release(lease.lease_id);
        } catch {
          throw new TargetPolicyError('workload grant release failed');
        }
      }
    }
    return Object.freeze({
      path: workspace.path, mode: workspace.mode, prepared: true, action: 'repo-cloned',
      repository: workspace.repo_url, branch: workspace.branch,
    });
  }

  async #prepareWorkspace(sandbox, workspace, request) {
    if (!workspace) return null;
    if (workspace.repo_url) return this.#prepareRepository(sandbox, workspace, request);
    if (request.secret_refs.length) {
      throw new TargetPolicyError('secret_refs require repository materialization in this slice');
    }
    if (!sandbox.fs || typeof sandbox.fs.createFolder !== 'function') {
      throw new TypeError('Daytona sandbox does not expose fs.createFolder()');
    }
    let exists = false;
    if (typeof sandbox.fs.getFileDetails === 'function') {
      try {
        await sandbox.fs.getFileDetails(workspace.path);
        exists = true;
      } catch (error) {
        if (!notFound(error)) throw error;
      }
    }
    if (!exists) await sandbox.fs.createFolder(workspace.path, workspace.mode);
    return Object.freeze({
      path: workspace.path, mode: workspace.mode, prepared: true,
      action: exists ? 'reused' : 'created', repository: null, branch: null,
    });
  }

  async #cleanupPartial(sandbox, { createdHere, disposable, attemptedStart }) {
    if (!sandbox) return 'none';
    if (createdHere && disposable) {
      try {
        if (typeof sandbox.delete === 'function') await sandbox.delete(60, true);
        else if (typeof this.client.delete === 'function') await this.client.delete(sandbox, 60, true);
        else return 'delete_unsupported';
        return 'deleted_disposable';
      } catch (error) {
        return notFound(error) ? 'already_deleted' : 'delete_failed';
      }
    }
    if (attemptedStart && typeof sandbox.stop === 'function') {
      try {
        await sandbox.stop();
        return createdHere ? 'stopped_preserved_named' : 'restored_existing_stopped';
      } catch {
        return createdHere ? 'preserved_named_stop_failed' : 'restore_existing_stop_failed';
      }
    }
    return createdHere ? 'preserved_named' : 'preserved_existing';
  }

  async prepare(request) {
    if (request.secret_refs.length) {
      if (!request.workspace?.repo_url) {
        throw new TargetPolicyError('secret_refs require repository materialization in this slice');
      }
      requireGrantBroker(this.grantBroker);
    }
    const profile = sandboxProfile(request.profile);
    let sandbox = null;
    let createdHere = false;
    let attemptedStart = false;
    let action = 'reused';
    let stage = 'lookup';
    try {
      sandbox = await this.#getByName(request.name);
      if (!sandbox) {
        stage = 'create';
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
        createdHere = true;
        action = 'created';
      }
      const state = stateOf(sandbox);
      if (!['started', 'running', 'creating'].includes(state)) {
        stage = 'start';
        if (typeof sandbox.start !== 'function') throw new TypeError('Daytona sandbox does not expose start()');
        attemptedStart = true;
        await sandbox.start();
        if (typeof sandbox.refreshData === 'function') await sandbox.refreshData();
        action = `${action}+started`;
      }
      if (request.disposable && typeof sandbox.setTtl === 'function') {
        stage = 'ttl';
        await sandbox.setTtl(request.ttl_minutes);
      }
      let workspace = null;
      if (request.workspace) {
        stage = 'workspace';
        workspace = await this.#prepareWorkspace(sandbox, request.workspace, request);
        action = `${action}+workspace-${workspace.action}`;
      }
      return this.#result(sandbox, request, action, workspace);
    } catch {
      const cleanup = await this.#cleanupPartial(sandbox, {
        createdHere,
        disposable: request.disposable,
        attemptedStart: attemptedStart || createdHere,
      });
      throw new TargetProvisionError({ provider: 'daytona', stage, cleanup });
    }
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
