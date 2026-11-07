import { spawn } from 'node:child_process';
import { createJob, createRunResult, newId } from '../../protocol/src/index.js';
import { AffinityError, assertDeviceAffinity, pickAddress } from './address.js';
import { getLocalIdentity, IdentityError } from './identity.js';
import { OutputRing } from './ring.js';
import { SessionStore } from './session.js';
import { evaluateWait } from './wait.js';
import { Policy } from '../../policy/src/index.js';
import { RuntimeLedgerAdapter } from './runtime-ledger.js';
import { AuditStore, resolveAuditDbPath } from '../../audit/src/index.js';
import { appendRunAudit } from './run-audit.js';

const SHELL_BASENAMES = new Set([
  'sh', 'bash', 'dash', 'zsh', 'ksh', 'ash', 'csh', 'tcsh', 'fish',
  'cmd', 'powershell', 'pwsh',
]);
const SHELL_WRAPPERS = new Set(['env', 'busybox', 'nohup', 'timeout', 'nice', 'setsid', 'sudo', 'xargs']);

function commandBase(value) {
  return String(value ?? '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
}

/**
 * Locate only the command operand of a known launcher. Looking through every
 * argv element would incorrectly classify "env printf sh" as shell execution.
 * Unrecognized wrapper options are denied conservatively rather than guessing
 * at the command boundary.
 */
function dispatchedCommand(wrapper, args) {
  const a = Array.isArray(args) ? args : [];
  let i = 0;
  const skipOptions = (valueOptions = new Set()) => {
    while (i < a.length) {
      const token = String(a[i]);
      if (token === '--') { i++; break; }
      if (!token.startsWith('-') || token === '-') break;
      if (valueOptions.has(token)) i += 2;
      else i++;
    }
  };
  if (wrapper === 'env') {
    while (i < a.length) {
      const token = String(a[i]);
      if (token === '--') { i++; break; }
      if (token === '-S' || token === '--split-string') {
        // env -S accepts a command line in a single argument. Refuse to
        // mistake a shell in that command for ordinary argument data.
        const split = a.slice(i + 1).join(' ').trim().match(/[^\s"'\\]+|"(?:\\.|[^"])*"|'[^']*'/g) || [];
        return split.length ? [split[0], split.slice(1)] : null;
      }
      if (token === '-u' || token === '--unset' || token === '-C' || token === '--chdir') { i += 2; continue; }
      if (/^(?:-i|-0|--ignore-environment|--null|--unset=|--chdir=)/.test(token)) { i++; continue; }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) { i++; continue; }
      break;
    }
  } else if (wrapper === 'busybox') {
    skipOptions();
  } else if (wrapper === 'nohup') {
    skipOptions();
  } else if (wrapper === 'timeout') {
    skipOptions(new Set(['-s', '--signal', '-k', '--kill-after']));
    if (i >= a.length) return null;
    i++; // DURATION
  } else if (wrapper === 'nice') {
    skipOptions(new Set(['-n', '--adjustment']));
  } else if (wrapper === 'setsid') {
    skipOptions();
  } else if (wrapper === 'sudo') {
    const valueOptions = new Set(['-u', '--user', '-g', '--group', '-h', '--host',
      '-p', '--prompt', '-C', '--close-from', '-r', '--role', '-t', '--type']);
    while (i < a.length) {
      const token = String(a[i]);
      if (token === '--') { i++; break; }
      if (!token.startsWith('-') || token === '-') break;
      if (['-s', '-i', '--shell', '--login'].includes(token)) return ['sh', []];
      i += valueOptions.has(token) ? 2 : 1;
    }
  } else if (wrapper === 'xargs') {
    skipOptions(new Set(['-I', '--replace', '-L', '--max-lines', '-n', '--max-args',
      '-P', '--max-procs', '-s', '--max-chars', '-d', '--delimiter', '-a', '--arg-file',
      '-E', '--eof', '-i', '-l']));
  }
  return i < a.length ? [a[i], a.slice(i + 1)] : null;
}

export function invocationRequiresShellCapability(executable, args = []) {
  let command = executable;
  let argv = Array.isArray(args) ? args : [];
  for (let depth = 0; depth < 16; depth++) {
    const base = commandBase(command);
    if (SHELL_BASENAMES.has(base)) return true;
    if (!SHELL_WRAPPERS.has(base)) return false;
    const next = dispatchedCommand(base, argv);
    if (!next) return false;
    [command, argv] = next;
  }
  // Excessive wrapper nesting cannot be proven non-shell.
  return true;
}

export function killProcessGroup(pgid, signal = 'SIGTERM') {
  if (pgid == null) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    try {
      process.kill(pgid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

function defaultShell() {
  if (process.platform === 'win32') return process.env.COMSPEC || 'cmd.exe';
  return process.env.SHELL || '/bin/sh';
}

function shellArgs(shell, command) {
  const name = String(shell).split(/[\\/]/).pop().toLowerCase();
  if (name === 'cmd' || name === 'cmd.exe') return ['/c', command];
  if (name === 'powershell' || name === 'powershell.exe') return ['-Command', command];
  if (name === 'pwsh' || name === 'pwsh.exe') return ['-Command', command];
  // Child env is explicit/allowlisted; a login shell could source user profiles
  // and silently reintroduce credentials or mutate PATH outside that contract.
  return ['-c', command];
}

/**
 * In-process PtyJob supervisor. Live jobs die with this process.
 * Durable identity (device/session cwd/env) lives in SessionStore and does
 * not move devices.
 */
export class JobSupervisor {
  constructor({
    device_id,
    host = 'local',
    persistDir = null,
    sessionStore = null,
    ringBytes,
    policy = null,
    runtimeLedger = null,
    auditStore = null,
    execConfinement = 'none',
  } = {}) {
    const id = device_id || getLocalIdentity().device_id;
    this.device_id = id;
    this.host = host;
    this.sessionStore = sessionStore || new SessionStore({ device_id: id, host, persistDir });
    if (this.sessionStore.device_id !== this.device_id) {
      throw new AffinityError('session store device_id does not match supervisor');
    }
    this.runtimeLedger = runtimeLedger || new RuntimeLedgerAdapter({ device_id: id, persistDir });
    this._ownsAuditStore = false;
    if (auditStore) {
      this.auditStore = auditStore;
    } else if (persistDir) {
      const dbPath = resolveAuditDbPath({ persistDir });
      this.auditStore = new AuditStore({ path: dbPath });
      this._ownsAuditStore = true;
    } else {
      this.auditStore = null;
    }
    this.ringBytes = ringBytes;
    // A declared native backend capability is not OS enforcement. Until
    // commanderd installs filesystem/network restrictions before spawn
    // (CHE-166), every execution path denies sandboxed-class processes.
    // Trusted-class execution remains explicit and ambient by contract.
    this.execConfinement = execConfinement;
    this.policy =
      policy ??
      Policy.sandboxed({
        principal: { id: 'jobs', kind: 'mcp' },
      });
    /** @type {Map<string, object>} */
    this.jobs = new Map();
    /** Running jobs only: pid -> job_id. Never a cross-device route. */
    this.pidIndex = new Map();
    this.defaultSession = null;
  }

  openSession(opts = {}) {
    const session = this.sessionStore.open({
      device_id: opts.device_id || this.device_id,
      session_id: opts.session_id,
      cwd: opts.cwd,
      envOverlay: opts.envOverlay,
      owner: opts.owner,
    });
    this.runtimeLedger?.recordSession(session);
    return session;
  }

  /** Request-scoped policy lease: fresh wall-time/step counters, shared rate limiter. */
  leasePolicy(options) {
    return this.policy.lease(options);
  }

  prepareRun({
    device_id,
    session_id,
    job_id,
    command,
    cwd,
    env,
    envOverlay = {},
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    const activePolicy = requestPolicy ?? this.leasePolicy();
    activePolicy.assertShell();
    activePolicy.assertExec();
    // Deny on the capability gap first so the reported cause is the missing
    // grant; sandboxed-class exec still fails closed below because no
    // execution backend installs OS isolation yet (CHE-166).
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    return {
      device_id: this.device_id,
      session_id,
      job_id: job_id || newId('job'),
      command,
      cwd: cwd || session.cwd,
      env: childEnv,
    };
  }

  prepareExec({
    device_id,
    session_id,
    job_id,
    executable,
    args = [],
    cwd,
    env,
    envOverlay = {},
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    if (!executable) throw new Error('executable is required');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    const activePolicy = requestPolicy ?? this.leasePolicy();
    activePolicy.assertExec();
    // Shell intent expressed through argv mode must still hold the dedicated
    // process.shell grant: /bin/sh -c <cmd> (directly or via env/busybox) is
    // the same authority as command-string execution and would otherwise
    // bypass the exec/shell capability split (audit CGC-2, 2026-11-06).
    if (invocationRequiresShellCapability(executable, args)) activePolicy.assertShell();
    // commanderd does not transmit or enforce this declared confinement.
    // Never let a label 'os-sandbox' authorize an unrestricted native spawn.
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    return {
      device_id: this.device_id,
      session_id,
      job_id: job_id || newId('job'),
      executable,
      args: Array.isArray(args) ? [...args] : [],
      cwd: cwd || session.cwd,
      env: childEnv,
    };
  }

  /**
   * Spawn a process group and register a stable job_id. Returns the job
   * record immediately; use waitFor() for wait policies.
   */
  spawnSync({
    device_id,
    session_id,
    job_id,
    command,
    executable,
    args,
    shell,
    cwd,
    env,
    envOverlay = {},
    timeoutMs = null,
    wait = 'exit',
    regex = null,
    idleMs = 200,
    onData = null,
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);

    const activePolicy = requestPolicy ?? this.leasePolicy();
    if (!executable || invocationRequiresShellCapability(executable, args)) activePolicy.assertShell();
    activePolicy.assertExec();
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    const workdir = cwd || session.cwd;
    const shellPath = shell || defaultShell();
    const spawnExecutable = executable || shellPath;
    const spawnArgs = executable ? args || [] : shellArgs(shellPath, command);

    const child = spawn(spawnExecutable, spawnArgs, {
      cwd: workdir,
      env: childEnv,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const jid = job_id || newId('job');
    const pid = child.pid ?? null;
    const started = Date.now();
    const ring = new OutputRing({ maxBytes: this.ringBytes });
    const proto = createJob({
      device_id: this.device_id,
      session_id,
      job_id: jid,
      pid,
      pgid: pid,
      state: 'running',
      timeout_ms: timeoutMs,
    });

    const job = {
      ...proto,
      command: command || [spawnExecutable, ...(spawnArgs || [])].join(' '),
      cwd: workdir,
      host: this.host,
      child,
      pgid: pid,
      ring,
      started,
      wait,
      regex,
      idleMs,
      timeoutMs,
      onData,
      exitCode: null,
      signal: null,
      exited: false,
      timeoutKilled: false,
      policy: activePolicy,
      budgetMs: activePolicy.remainingWallTimeMs(),
    };

    this.jobs.set(jid, job);
    if (pid != null) this.pidIndex.set(pid, jid);
    this.runtimeLedger?.recordJob(job);
    this._attachChild(job);
    return job;
  }

  /**
   * Register a child already spawned by mcp-compat. Same job identity rules
   * as spawnSync: PID is local, job_id is stable, device affinity is sticky.
   */
  adopt({
    child,
    device_id,
    session_id,
    job_id,
    command = '',
    cwd,
    timeoutMs = null,
    onData = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to adopt a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    if (!child) throw new Error('adopt requires a child process');

    const jid = job_id || newId('job');
    const pid = child.pid ?? null;
    const proto = createJob({
      device_id: this.device_id,
      session_id,
      job_id: jid,
      pid,
      pgid: pid,
      state: 'running',
      timeout_ms: timeoutMs,
    });
    const job = {
      ...proto,
      command,
      cwd: cwd || session.cwd,
      host: this.host,
      child,
      pgid: pid,
      ring: new OutputRing({ maxBytes: this.ringBytes }),
      started: Date.now(),
      wait: 'timeout',
      regex: null,
      idleMs: 200,
      timeoutMs,
      onData,
      exitCode: null,
      signal: null,
      exited: false,
      timeoutKilled: false,
    };
    this.jobs.set(jid, job);
    if (pid != null) this.pidIndex.set(pid, jid);
    this.runtimeLedger?.recordJob(job);
    this._attachChild(job);
    return job;
  }

  _attachChild(job) {
    const { child, ring, onData, pid, job_id: jid } = job;
    const onChunk = (stream) => (buf) => {
      const text = buf.toString();
      ring.append(stream, buf);
      if (typeof onData === 'function') onData(stream, text);
    };
    child.stdout?.on('data', onChunk('stdout'));
    child.stderr?.on('data', onChunk('stderr'));
    child.on('error', (error) => {
      job.exited = true;
      job.state = 'failed';
      this.runtimeLedger?.recordJob(job, error instanceof Error ? error.message : 'child_error');
    });
    child.on('close', (code, signal) => {
      job.exited = true;
      job.exitCode = code;
      job.signal = signal;
      if (job.state !== 'cancelled') job.state = signal ? 'signaled' : 'exited';
      if (pid != null && this.pidIndex.get(pid) === jid) {
        this.pidIndex.delete(pid);
      }
      this.runtimeLedger?.recordJob(job);
    });
  }

  run(opts) {
    // Reject malformed input before spawning a process or consuming a job lease.
    if (opts?.stdin != null && typeof opts.stdin !== 'string') {
      throw new Error('stdin must be a string');
    }
    const job = this.spawnSync(opts);
    if (opts?.stdin != null) {
      job.child.stdin?.end(opts.stdin);
    } else {
      job.child.stdin?.end();
    }
    return this.waitFor(job, opts).then((result) => ({ job, result }));
  }

  waitFor(job, opts = {}) {
    const wait = opts.wait ?? job.wait ?? 'exit';
    const regex = opts.regex ?? job.regex;
    const idleMs = opts.idleMs ?? job.idleMs ?? 200;
    const timeoutMs = opts.timeoutMs ?? job.timeoutMs;
    // Request-scoped: the job's spawn-time lease, not the gateway-lifetime
    // policy, so gateway uptime cannot starve a fresh request (#56).
    const budgetMs = job.budgetMs ?? (job.policy ?? this.policy).remainingWallTimeMs();

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (decision) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        if (decision.kill) {
          job.timeoutKilled = true;
          killProcessGroup(job.pgid, 'SIGKILL');
        }
        try {
          resolve(this._result(job, decision));
        } catch (err) {
          reject(err);
        }
      };

      const tick = () => {
        if (settled) return;
        let decision;
        try {
          decision = evaluateWait({
            wait,
            regex,
            idleMs,
            timeoutMs,
            budgetMs,
            started: job.started,
            lastOutputAt: job.ring.lastOutputAt,
            output: job.ring.combinedString(),
            exited: job.exited,
            now: Date.now(),
          });
        } catch (err) {
          settled = true;
          clearInterval(timer);
          reject(err);
          return;
        }
        if (decision.done) finish(decision);
      };

      const timer = setInterval(tick, 25);
      job.child.stdout?.on('data', tick);
      job.child.stderr?.on('data', tick);
      job.child.on('close', tick);
      job.child.on('error', tick);
      tick();
    });
  }

  _result(job, decision) {
    let status = 'running';
    if (job.timeoutKilled) status = 'timeout';
    else if (job.exited) status = job.signal ? 'signaled' : 'exited';
    else status = 'running';

    const recorded = appendRunAudit(this.auditStore, {
      device_id: job.device_id,
      session_id: job.session_id,
      job_id: job.job_id,
      status,
      command: job.command,
      exitCode: job.exitCode,
      principal: job.policy?.principal?.id ?? this.policy?.principal?.id ?? 'jobs',
      waitReason: decision.reason,
    });
    const result = createRunResult({
      status,
      exit_code: job.exitCode,
      signal: job.signal,
      stdout: job.ring.stdoutString(),
      stderr: job.ring.stderrString(),
      duration_ms: Date.now() - job.started,
      cwd: job.cwd,
      host: this.host,
      device_id: job.device_id,
      session_id: job.session_id,
      job_id: job.job_id,
      pid: job.pid,
      files_changed: [],
      snapshot_id: null,
      audit_id: recorded?.audit_id ?? null,
    });
    result.stdout_cursor = job.ring.stdoutCursor;
    result.stderr_cursor = job.ring.stderrCursor;
    result.wait_reason = decision.reason;
    return result;
  }

  getJob({ device_id, session_id, job_id }) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!job_id) return null;
    const job = this.jobs.get(job_id);
    if (!job) return null;
    if (job.device_id !== this.device_id) {
      throw new AffinityError('job cannot be routed to another device');
    }
    if (session_id && job.session_id !== session_id) return null;
    return job;
  }

  /**
   * PID is a local attribute. Lookup only succeeds on this device, and when
   * session_id is provided, only inside that session. A colliding PID never
   * rewrites another job_id.
   */
  lookupPid(pid, { device_id, session_id } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!Number.isInteger(pid)) return null;
    const jobId = this.pidIndex.get(pid);
    if (!jobId) return null;
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.device_id !== this.device_id) return null;
    if (session_id && job.session_id !== session_id) return null;
    return job;
  }

  /**
   * Donor MCP still sends pid. Resolve job_id first; pid is a fallback local
   * lookup only. Never treat pid as a route onto another device.
   */
  resolveHandle(args = {}) {
    const addr = pickAddress(args);
    const local = { device_id: this.device_id };
    try {
      assertDeviceAffinity(addr.device_id || this.device_id, this.device_id);
    } catch {
      return null;
    }
    if (addr.job_id) {
      return this.getJob({
        device_id: addr.device_id || this.device_id,
        session_id: addr.session_id,
        job_id: addr.job_id,
      });
    }
    if (Number.isInteger(addr.pid)) {
      return this.lookupPid(addr.pid, {
        device_id: addr.device_id || local.device_id,
        session_id: addr.session_id,
      });
    }
    return null;
  }

  snapshot(args) {
    const job = this.resolveHandle(args);
    if (!job) return null;
    return this._result(job, { reason: 'snapshot', kill: false });
  }

  readWindow(args, { stream = 'stdout', maxBytes } = {}) {
    const job = this.resolveHandle(args);
    if (!job) return null;
    return job.ring.window(stream, { maxBytes });
  }

  writeStdin(args, input) {
    const job = this.resolveHandle(args);
    if (!job || !job.child?.stdin || job.child.stdin.destroyed) return false;
    const text = input.endsWith('\n') ? input : `${input}\n`;
    return job.child.stdin.write(text);
  }

  cancel(args, { signal = 'SIGTERM', killDelayMs = 200 } = {}) {
    const job = typeof args === 'string' ? this.jobs.get(args) : this.resolveHandle(args);
    // A terminal job remains queryable and durably recorded, but its former
    // process-group id is no longer authority to signal anything.  In
    // particular, an OS may reuse that id after the child exits.
    if (!job || job.exited) return false;
    const ok = killProcessGroup(job.pgid, signal);
    if (killDelayMs > 0) {
      setTimeout(() => {
        if (!job.exited) killProcessGroup(job.pgid, 'SIGKILL');
      }, killDelayMs);
    }
    return ok;
  }

  listJobs({ device_id, session_id } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) return Array.from(this.jobs.values());
    return Array.from(this.jobs.values()).filter(job => job.session_id === session_id);
  }

  /**
   * Drop live jobs as if this process exited. Persisted sessions remain.
   * In-flight children are killed so tests do not leak process groups.
   */
  forgetLiveJobs({ kill = true } = {}) {
    if (kill) {
      for (const job of this.jobs.values()) {
        if (!job.exited) {
          job.state = 'cancelled';
          this.runtimeLedger?.recordJob(job, 'supervisor_dispose');
          killProcessGroup(job.pgid, 'SIGKILL');
        }
      }
    }
    this.jobs.clear();
    this.pidIndex.clear();
  }

  dispose() {
    this.forgetLiveJobs({ kill: true });
    // forgetLiveJobs records the terminal supervisor_dispose state before
    // killing children. Late close/error events must not write persistence
    // after disposal, because the owner may immediately tear down persistDir.
    this.runtimeLedger = null;
    if (this._ownsAuditStore && this.auditStore) {
      try {
        this.auditStore.close();
      } catch {
        // already closed
      }
      this.auditStore = null;
    }
  }
}

let shared = null;

export function peekSharedSupervisor() {
  return shared;
}

export function getSharedSupervisor() {
  if (!shared) {
    const id = getLocalIdentity();
    const persistDir = process.env.COMMANDER_JOBS_DIR || null;
    shared = new JobSupervisor({
      device_id: id.device_id,
      host: id.host,
      persistDir,
    });
    shared.defaultSession = shared.openSession({
      device_id: id.device_id,
      session_id: id.session_id,
      cwd: process.cwd(),
    });
  }
  const envDevice = process.env.COMMANDER_DEVICE_ID;
  if (envDevice && shared.device_id !== envDevice) {
    throw new IdentityError('COMMANDER_DEVICE_ID does not match supervisor device');
  }
  return shared;
}

export function installSharedSupervisor(supervisor) {
  shared = supervisor;
}

export function resetSharedSupervisorForTests() {
  if (shared) shared.dispose();
  shared = null;
}
