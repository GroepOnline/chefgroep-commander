import { SandboxProvider, TargetPolicyError, TargetProvisionError } from './provider.js';
import { sandboxProfile } from './profiles.js';
import { requireGrantBroker, validateGitGrant } from './grants.js';
import { resolveCommanderdArtifact, sha256Buffer } from './artifacts.js';

const CAPABILITIES = Object.freeze([
  'process.exec',
  'files.read',
  'files.write',
  'git',
  'lifecycle.start',
  'lifecycle.stop',
]);

const DESKTOP_CAPABILITIES = Object.freeze([
  'desktop.view',
  'desktop.screenshot',
  'desktop.input.mouse',
  'desktop.input.keyboard',
  'browser.interactive',
]);

const REQUIRED_COMPUTER_USE_PROCESSES = Object.freeze(['xvfb', 'xfce4', 'x11vnc', 'novnc']);
const BROWSER_PROBE = 'command -v google-chrome || command -v chromium || command -v chromium-browser || command -v firefox';
const OFFICIAL_DASHBOARD_URL = 'https://app.daytona.io/dashboard/sandboxes';
const DEFAULT_DESKTOP_READINESS_ATTEMPTS = 20;
const DEFAULT_DESKTOP_READINESS_DELAY_MS = 500;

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

function canonicalDomainAllowList(value) {
  if (typeof value !== 'string') return null;
  const domains = value.split(',').map((domain) => domain.trim());
  return domains.length && domains.every(Boolean) ? domains.join(',') : null;
}

export class DaytonaSandboxProvider extends SandboxProvider {
  constructor({ client, target = 'eu', imageFactory, image = 'ubuntu:24.04', dashboardUrl = null, grantBroker = null, artifactResolver = null, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), desktopReadinessAttempts = DEFAULT_DESKTOP_READINESS_ATTEMPTS, desktopReadinessDelayMs = DEFAULT_DESKTOP_READINESS_DELAY_MS } = {}) {
    super('daytona');
    if (!client || typeof client.create !== 'function' || typeof client.get !== 'function') {
      throw new TypeError('Daytona provider requires an SDK-compatible client with get() and create()');
    }
    if (typeof imageFactory !== 'function') {
      throw new TypeError('Daytona provider requires imageFactory from the runtime SDK composition');
    }
    if (dashboardUrl !== null && dashboardUrl !== OFFICIAL_DASHBOARD_URL) {
      throw new TypeError('Daytona dashboard integration must use the official authenticated dashboard URL');
    }
    this.client = client;
    this.target = target;
    this.imageFactory = imageFactory;
    this.image = image;
    this.dashboardUrl = dashboardUrl;
    this.grantBroker = grantBroker;
    this.artifactResolver = artifactResolver;
    this.now = now;
    if (typeof sleep !== 'function') throw new TypeError('desktop readiness sleep must be a function');
    if (!Number.isSafeInteger(desktopReadinessAttempts) || desktopReadinessAttempts < 1 || desktopReadinessAttempts > 120) {
      throw new TypeError('desktop readiness attempts must be an integer between 1 and 120');
    }
    if (!Number.isSafeInteger(desktopReadinessDelayMs) || desktopReadinessDelayMs < 0 || desktopReadinessDelayMs > 60_000) {
      throw new TypeError('desktop readiness delay must be an integer between 0 and 60000 ms');
    }
    this.sleep = sleep;
    this.desktopReadinessAttempts = desktopReadinessAttempts;
    this.desktopReadinessDelayMs = desktopReadinessDelayMs;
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

  #result(sandbox, request, action, workspace = null, bootstrap = null, desktop = null) {
    const profile = sandboxProfile(request.profile);
    const resources = {
      cpu: sandbox.cpu ?? null,
      memory: sandbox.memory ?? null,
      disk: sandbox.disk ?? null,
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
      bootstrap,
      capabilities: desktop ? [...CAPABILITIES, ...DESKTOP_CAPABILITIES] : CAPABILITIES,
      provider_ref: providerRef(sandbox),
      desktop,
      evidence: {
        provider: 'daytona',
        target: this.target,
        action,
        request_id: request.request_id,
        profile_match: profileMatch,
      },
    };
  }

  #validateDesktopRequest(profile, request) {
    if (!profile.desktop) return;
    if (!this.dashboardUrl) {
      throw new TargetPolicyError('browser profile requires an authenticated dashboard integration');
    }
    if (profile.desktop.requiresDisposable && !request.disposable) {
      throw new TargetPolicyError('browser profile requires a disposable target');
    }
    if (request.ttl_minutes > profile.desktop.maxTtlMinutes) {
      throw new TargetPolicyError(`browser profile TTL must not exceed ${profile.desktop.maxTtlMinutes} minutes`);
    }
    if (request.secret_refs.length || request.workspace || request.bootstrap) {
      throw new TargetPolicyError('browser profile forbids secrets, workspaces, and bootstrap artifacts');
    }
  }

  async #prepareDesktop(sandbox, request, profile) {
    if (!profile.desktop) return null;
    if (typeof sandbox.refreshData !== 'function') {
      throw new TargetPolicyError('Daytona sandbox does not expose refreshed desktop network state');
    }
    await sandbox.refreshData();
    const expectedDomains = profile.desktop.network.domainAllowList.join(',');
    if (sandbox.public !== false || canonicalDomainAllowList(sandbox.domainAllowList) !== expectedDomains) {
      throw new TargetPolicyError('Daytona sandbox does not match the required private desktop network policy');
    }
    if (sandbox.networkBlockAll === true || String(sandbox.networkAllowList || '').trim()) {
      throw new TargetPolicyError('Daytona sandbox does not match the required domain-only desktop network policy');
    }
    const computerUse = sandbox?.computerUse;
    if (!computerUse || typeof computerUse.start !== 'function' || typeof computerUse.getProcessStatus !== 'function') {
      throw new TargetPolicyError('Daytona sandbox does not expose the required computerUse API');
    }
    if (!sandbox.process || typeof sandbox.process.executeCommand !== 'function') {
      throw new TargetPolicyError('Daytona sandbox does not expose the required browser probe API');
    }

    await computerUse.start();
    let pending = [...REQUIRED_COMPUTER_USE_PROCESSES];
    for (let attempt = 0; attempt < this.desktopReadinessAttempts; attempt += 1) {
      const statuses = await Promise.all(REQUIRED_COMPUTER_USE_PROCESSES.map(async (name) => {
        try {
          return [name, await computerUse.getProcessStatus(name)];
        } catch {
          return [name, null];
        }
      }));
      pending = statuses.filter(([name, status]) => status?.running !== true || status?.processName !== name).map(([name]) => name);
      if (!pending.length) break;
      if (attempt + 1 < this.desktopReadinessAttempts) await this.sleep(this.desktopReadinessDelayMs);
    }
    if (pending.length) {
      throw new TargetPolicyError(`Daytona computerUse processes not ready: ${pending.join(', ')}`);
    }
    const browser = await sandbox.process.executeCommand(BROWSER_PROBE, undefined, undefined, 10);
    if (Number(browser?.exitCode) !== 0 || !String(browser?.result ?? '').trim()) {
      throw new TargetPolicyError('Daytona sandbox does not contain an interactive browser');
    }

    return Object.freeze({
      ready: true,
      access: Object.freeze({
        mode: 'provider-dashboard-vnc',
        dashboard_url: this.dashboardUrl,
        authentication: 'provider-dashboard-session',
      }),
      browser: Object.freeze({ available: true, launcher: 'provider-verified' }),
      artifacts: Object.freeze({ export: 'digest-ref-only' }),
    });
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
      repository_identity: workspace.repository_identity,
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
      // @daytona/sdk@0.207.0 returns the URL string (or undefined), not a
      // remote-details object. Treat every other shape as unverifiable.
      const remoteUrl = typeof remote === 'string' ? remote.replace(/\.git$/, '') : '';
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
    let cloneError = null;
    try {
      const git = lease?.git;
      await sandbox.git.clone(
        workspace.repo_url, workspace.path, workspace.branch ?? undefined, undefined,
        git?.username, git?.password, false, workspace.depth,
      );
    } catch (error) {
      cloneError = error;
    }
    let releaseError = null;
    if (lease) {
      try {
        await this.grantBroker.release(lease.lease_id);
      } catch (error) {
        releaseError = error;
      }
    }
    if (cloneError) throw cloneError;
    if (releaseError) throw new TargetPolicyError('workload grant release failed');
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

  async #prepareCommanderd(sandbox, artifact) {
    const fs = sandbox?.fs;
    if (!fs || typeof fs.uploadFile !== 'function' || typeof fs.downloadFile !== 'function'
      || typeof fs.setFilePermissions !== 'function' || typeof fs.createFolder !== 'function') {
      throw new TypeError('Daytona sandbox does not expose required commanderd bootstrap filesystem APIs');
    }
    const binDir = '.chef/bin';
    const remotePath = '.chef/bin/commanderd';
    let binDirExists = false;
    if (typeof fs.getFileDetails === 'function') {
      try {
        await fs.getFileDetails(binDir);
        binDirExists = true;
      } catch (error) {
        if (!notFound(error)) throw error;
      }
    }
    if (!binDirExists) await fs.createFolder(binDir, '755');

    let action = 'uploaded';
    let needsUpload = true;
    try {
      const existing = await fs.downloadFile(remotePath);
      if (Buffer.isBuffer(existing) && sha256Buffer(existing) === artifact.sha256) {
        needsUpload = false;
        action = 'reused';
      }
    } catch (error) {
      if (!notFound(error)) throw error;
    }
    if (needsUpload) await fs.uploadFile(artifact.bytes, remotePath);
    await fs.setFilePermissions(remotePath, { mode: '755' });
    const remoteBytes = await fs.downloadFile(remotePath);
    if (!Buffer.isBuffer(remoteBytes) || remoteBytes.length !== artifact.size
      || sha256Buffer(remoteBytes) !== artifact.sha256) {
      throw new Error('remote commanderd artifact digest verification failed');
    }
    return Object.freeze({
      kind: 'commanderd', version: artifact.version, source_sha: artifact.source_sha,
      sha256: artifact.sha256, provenance_verified: artifact.provenance_verified,
      bytes: artifact.size, remote_path: remotePath, verified: true, action,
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
    this.#validateDesktopRequest(profile, request);
    let sandbox = null;
    let artifact = null;
    let createdHere = false;
    let attemptedStart = false;
    let action = 'reused';
    let stage = 'lookup';
    try {
      if (request.bootstrap) {
        stage = 'artifact';
        artifact = await resolveCommanderdArtifact(this.artifactResolver, request.bootstrap, {
          provider: 'daytona', request_id: request.request_id, profile: request.profile,
        });
      }
      stage = 'lookup';
      sandbox = await this.#getByName(request.name);
      if (sandbox && request.disposable) {
        throw new TargetPolicyError('existing named sandboxes cannot be prepared as disposable');
      }
      if (!sandbox) {
        stage = 'create';
        const params = {
          name: request.name,
          // Commander runs `commanderd` via process.exec rather than the SDK
          // language toolbox. We pick `python` explicitly so the runtime does
          // not depend on an SDK default, and so any future SDK change that
          // tightens the language enum cannot silently rename our labels.
        language: 'python',
          labels: {
            ...request.labels,
            'commander.lifecycle': 'ephemeral',
            'commander.profile': request.profile,
            'commander.request_id': request.request_id,
          },
          // Cost cap: auto-stop after at most 60 minutes of inactivity even for
          // longer-lived (non-disposable) targets. Disposable non-desktop
          // targets set an explicit TTL via setTtl below; desktop targets set
          // theirs at creation so no later call can re-anchor the deadline.
          // Non-disposable targets are never auto-deleted and can be restarted.
          autoStopInterval: Math.min(request.ttl_minutes, 60),
          autoDeleteInterval: -1,
        };
        if (!profile.desktop) params.image = this.imageFactory(this.image);
        if (profile.desktop) {
          params.public = profile.desktop.network.public;
          params.domainAllowList = profile.desktop.network.domainAllowList.join(',');
          params.ttlMinutes = request.ttl_minutes;
        }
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
      if (request.disposable && !profile.desktop) {
        stage = 'ttl';
        if (typeof sandbox.setTtl !== 'function') {
          throw new TypeError('Daytona sandbox does not expose setTtl() required for disposable targets');
        }
        await sandbox.setTtl(request.ttl_minutes);
      }
      let desktop = null;
      if (profile.desktop) {
        stage = 'desktop';
        desktop = await this.#prepareDesktop(sandbox, request, profile);
        action = `${action}+desktop-ready`;
      }
      let workspace = null;
      if (request.workspace) {
        stage = 'workspace';
        workspace = await this.#prepareWorkspace(sandbox, request.workspace, request);
        action = `${action}+workspace-${workspace.action}`;
      }
      let bootstrap = null;
      if (artifact) {
        stage = 'bootstrap';
        bootstrap = await this.#prepareCommanderd(sandbox, artifact);
        action = `${action}+commanderd-${bootstrap.action}`;
      }
      return this.#result(sandbox, request, action, workspace, bootstrap, desktop);
    } catch (error) {
      const cleanup = await this.#cleanupPartial(sandbox, {
        createdHere,
        disposable: request.disposable,
        attemptedStart: attemptedStart || createdHere,
      });
      if (error instanceof TargetPolicyError || error?.name === 'TargetPolicyError') {
        error.provider ??= 'daytona';
        error.stage ??= stage;
        error.cleanup ??= cleanup;
        throw error;
      }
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
    if (target?.disposable !== true) {
      throw new TargetPolicyError('destroy requires a disposable target');
    }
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
