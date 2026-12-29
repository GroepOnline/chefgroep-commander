import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildChildEnv } from '../../jobs/src/env.js';

const execFileAsync = promisify(execFile);

const ACTIONS = new Set(['status', 'start', 'stop', 'restart', 'enable', 'disable']);
const SCOPES = new Set(['user', 'system']);
const UNIT_RE = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,253}\.(?:service|socket|timer|path|target)$/;

export class ServiceControlError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'ServiceControlError';
    this.code = code;
    this.details = details;
  }
}

function validate(action, scope, unit) {
  if (!ACTIONS.has(action)) throw new ServiceControlError('invalid service action', 'SERVICE_INVALID');
  if (!SCOPES.has(scope)) throw new ServiceControlError('service scope must be user or system', 'SERVICE_INVALID');
  if (typeof unit !== 'string' || !UNIT_RE.test(unit)) {
    throw new ServiceControlError('invalid systemd unit name', 'SERVICE_INVALID');
  }
}

function childEnv() {
  const overlay = {};
  for (const key of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[key]) overlay[key] = process.env[key];
  }
  return buildChildEnv(overlay);
}
function parseShow(stdout) {
  const fields = {};
  for (const line of String(stdout || '').split('\n')) {
    const pos = line.indexOf('=');
    if (pos <= 0) continue;
    fields[line.slice(0, pos)] = line.slice(pos + 1);
  }
  return {
    id: fields.Id || null,
    load_state: fields.LoadState || null,
    active_state: fields.ActiveState || null,
    sub_state: fields.SubState || null,
    unit_file_state: fields.UnitFileState || null,
  };
}

export class SystemdServiceController {
  constructor({ policy, systemctlPath = 'systemctl', timeoutMs = 10_000 } = {}) {
    if (!policy) throw new ServiceControlError('service controller requires policy', 'SERVICE_INVALID');
    this.policy = policy;
    this.systemctlPath = systemctlPath;
    this.timeoutMs = timeoutMs;
  }

  #args(scope, tail) {
    return scope === 'user' ? ['--user', ...tail] : [...tail];
  }

  async #run(args) {
    if (process.platform !== 'linux') {
      throw new ServiceControlError('systemd service control requires Linux', 'SERVICE_UNSUPPORTED');
    }
    try {
      const { stdout } = await execFileAsync(this.systemctlPath, args, {
        encoding: 'utf8',
        env: childEnv(),
        timeout: this.timeoutMs,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      });
      return stdout;
    } catch (err) {
      if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new ServiceControlError('systemctl execution failed', 'SERVICE_SPAWN_FAILED');
      }
      if (err?.killed === true || err?.code === 'ETIMEDOUT') {
        throw new ServiceControlError('systemctl execution failed', 'SERVICE_TIMEOUT');
      }
      if (typeof err?.code === 'number' || err?.signal) {
        throw new ServiceControlError('systemctl command failed', 'SERVICE_COMMAND_FAILED', {
          exit_code: typeof err?.code === 'number' ? err.code : null,
        });
      }
      throw new ServiceControlError('systemctl execution failed', 'SERVICE_SPAWN_FAILED');
    }
  }

  async #status(scope, unit) {
    const stdout = await this.#run(this.#args(scope, [
      'show', unit, '--no-pager',
      '--property=Id,LoadState,ActiveState,SubState,UnitFileState',
    ]));
    return { scope, unit, ...parseShow(stdout) };
  }

  async execute({ action = 'status', scope = 'user', unit, apply = false, principal } = {}) {
    validate(action, scope, unit);
    const policy = principal ? this.policy.lease({ principal }) : this.policy;
    policy.assertService(`${action}:${scope}:${unit}`);
    if (action === 'status') {
      return { action, applied: false, planned: false, observed: await this.#status(scope, unit) };
    }
    if (apply !== true) {
      return { action, applied: false, planned: true, observed: await this.#status(scope, unit) };
    }
    await this.#run(this.#args(scope, [action, unit]));
    return { action, applied: true, planned: false, observed: await this.#status(scope, unit) };
  }
}

export const SERVICE_ACTIONS = Object.freeze([...ACTIONS]);
export const SERVICE_SCOPES = Object.freeze([...SCOPES]);
