import fs from 'node:fs';
import path from 'node:path';
import { createSession, makeAddress, newId } from '../../protocol/src/index.js';
import { AffinityError, assertDeviceAffinity } from './address.js';
import { buildChildEnv } from './env.js';
import { ensureStateDir } from './paths.js';

const STATE_FILE = 'sessions.json';

function requireEnvOverlay(value, name) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value;
}

/**
 * Durable session table: cwd + env overlay, keyed by device_id/session_id.
 * Live processes are NOT stored here. Overlay values stay private to this store.
 */
export class SessionStore {
  constructor({ device_id, host = 'local', persistDir = null } = {}) {
    this.device_id = device_id || newId('dev');
    this.host = host;
    this.persistDir = persistDir ? ensureStateDir(persistDir) : null;
    this.sessions = new Map();
    if (this.persistDir) this._load();
  }

  open({ device_id, session_id, cwd, envOverlay = {}, owner = null } = {}) {
    const dev = device_id || this.device_id;
    assertDeviceAffinity(dev, this.device_id);
    const sid = session_id || newId('ses');
    const normalizedEnvOverlay = requireEnvOverlay(envOverlay, 'envOverlay');
    makeAddress({ device_id: this.device_id, session_id: sid, job_id: 'job_placeholder' });

    const existing = this.sessions.get(sid);
    if (existing) {
      if (existing.device_id !== this.device_id) {
        throw new AffinityError('session cannot be resumed on another device');
      }
      if (cwd) existing.cwd = cwd;
      if (Object.keys(normalizedEnvOverlay).length > 0) {
        existing.env_overlay = { ...existing.env_overlay, ...normalizedEnvOverlay };
        existing.env_keys = Object.keys(existing.env_overlay);
      }
      this._save();
      return existing;
    }

    const overlay = { ...normalizedEnvOverlay };
    const record = {
      device_id: this.device_id,
      session_id: sid,
      cwd: cwd || process.cwd(),
      env_overlay: overlay,
      env_keys: Object.keys(overlay),
      owner,
      created_at: new Date().toISOString(),
      status: 'open',
      host: this.host,
    };
    this.sessions.set(sid, record);
    this._save();
    return record;
  }

  get({ device_id, session_id }) {
    if (!session_id) return null;
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    const record = this.sessions.get(session_id);
    if (!record) return null;
    if (record.device_id !== this.device_id) {
      throw new AffinityError('session cannot be resumed on another device');
    }
    return record;
  }

  touchCwd(session_id, cwd) {
    const record = this.sessions.get(session_id);
    if (!record) return false;
    record.cwd = cwd;
    this._save();
    return true;
  }

  childEnv(session_id, extraOverlay = {}) {
    const record = this.sessions.get(session_id);
    const normalizedExtraOverlay = requireEnvOverlay(extraOverlay, 'extraOverlay');
    const baseOverlay = record?.env_overlay ? { ...record.env_overlay } : {};
    const overlay = { ...baseOverlay, ...normalizedExtraOverlay };
    return buildChildEnv(overlay);
  }

  protocolView(session_id) {
    const record = this.sessions.get(session_id);
    if (!record) return null;
    return createSession({
      device_id: record.device_id,
      session_id: record.session_id,
      cwd: record.cwd,
      env_keys: record.env_keys,
      owner: record.owner,
      created_at: record.created_at,
      status: record.status,
    });
  }

  _load() {
    const file = path.join(this.persistDir, STATE_FILE);
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw.device_id && raw.device_id !== this.device_id) {
      throw new AffinityError(
        `persisted sessions belong to ${raw.device_id}, not ${this.device_id}`,
      );
    }
    for (const [sid, rec] of Object.entries(raw.sessions || {})) {
      this.sessions.set(sid, rec);
    }
  }

  _save() {
    if (!this.persistDir) return;
    const file = path.join(this.persistDir, STATE_FILE);
    const payload = {
      device_id: this.device_id,
      host: this.host,
      sessions: Object.fromEntries(this.sessions),
    };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
