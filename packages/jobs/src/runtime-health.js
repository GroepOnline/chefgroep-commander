import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LEDGER_STATES, ledgerStructureError } from './runtime-ledger-schema.js';

const LEDGER_FILES = [
  'runtime.json',
  'native-run-runtime.json',
  'native-tasks-runtime.json',
];

const DEFAULT_HEALTH_CACHE_MAX_ENTRIES = 256;

function emptyCounts() {
  return Object.fromEntries(LEDGER_STATES.map((state) => [state, 0]));
}

function emptyLedgerSummary() {
  return { status: 'empty', present: false, counts: { jobs: emptyCounts(), tasks: emptyCounts() } };
}

function corruptLedgerSummary() {
  return { status: 'corrupt', present: true, counts: { jobs: emptyCounts(), tasks: emptyCounts() } };
}

function summarizeLedgerContent(raw, deviceId) {
  const counts = { jobs: emptyCounts(), tasks: emptyCounts() };
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: 'corrupt', present: true, counts };
  }
  const structure = ledgerStructureError(value, deviceId);
  if (structure) return { status: structure, present: true, counts };
  for (const [key, source] of [['jobs', value.jobs], ['tasks', value.tasks]]) {
    for (const item of source) {
      counts[key][item.state] += 1;
    }
  }
  return { status: 'ok', present: true, counts };
}

function summarizeLedger(file, deviceId) {
  if (!file || !fs.existsSync(file)) return emptyLedgerSummary();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return corruptLedgerSummary();
  }
  return summarizeLedgerContent(raw, deviceId);
}

export function createRuntimeHealthCache({ maxEntries = DEFAULT_HEALTH_CACHE_MAX_ENTRIES } = {}) {
  const boundedMax =
    Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_HEALTH_CACHE_MAX_ENTRIES;
  return {
    entries: new Map(),
    inFlight: new Map(),
    latestMetaKey: new Map(),
    maxEntries: boundedMax,
  };
}

const defaultRuntimeHealthCache = createRuntimeHealthCache();

function cacheSlotKey(file, deviceId) {
  return `${file}\0${typeof deviceId}:${String(deviceId)}`;
}

function cacheMetaKey(slotKey, stat) {
  return `${slotKey}\0${stat.mtimeMs}\0${stat.size}\0${stat.ino}`;
}

function setBoundedCacheEntry(cache, slotKey, entry) {
  if (cache.entries.has(slotKey)) {
    cache.entries.delete(slotKey);
  } else if (cache.entries.size >= cache.maxEntries) {
    const oldestKey = cache.entries.keys().next().value;
    if (oldestKey !== undefined) {
      cache.entries.delete(oldestKey);
      cache.latestMetaKey.delete(oldestKey);
    }
  }
  cache.entries.set(slotKey, entry);
}

function evictCacheSlot(cache, slotKey) {
  cache.entries.delete(slotKey);
  cache.latestMetaKey.delete(slotKey);
}

async function summarizeLedgerAsync(file, deviceId, { cache, fsOps }) {
  if (!file) return emptyLedgerSummary();
  const slotKey = cacheSlotKey(file, deviceId);
  let stat;
  try {
    stat = await fsOps.stat(file);
  } catch (err) {
    evictCacheSlot(cache, slotKey);
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return emptyLedgerSummary();
    }
    return corruptLedgerSummary();
  }

  const metaKey = cacheMetaKey(slotKey, stat);
  const cached = cache.entries.get(slotKey);
  if (cached && cached.metaKey === metaKey) {
    setBoundedCacheEntry(cache, slotKey, cached);
    return cached.summary;
  }

  const existing = cache.inFlight.get(metaKey);
  if (existing) return existing;

  cache.latestMetaKey.set(slotKey, metaKey);
  const pending = (async () => {
    let raw;
    try {
      raw = await fsOps.readFile(file, 'utf8');
    } catch (err) {
      if (cache.latestMetaKey.get(slotKey) === metaKey) {
        evictCacheSlot(cache, slotKey);
      }
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        return emptyLedgerSummary();
      }
      return corruptLedgerSummary();
    }
    const summary = summarizeLedgerContent(raw, deviceId);
    if (cache.latestMetaKey.get(slotKey) === metaKey) {
      setBoundedCacheEntry(cache, slotKey, { metaKey, summary });
    }
    return summary;
  })();

  cache.inFlight.set(metaKey, pending);
  try {
    return await pending;
  } finally {
    if (cache.inFlight.get(metaKey) === pending) {
      cache.inFlight.delete(metaKey);
    }
  }
}

function executable(file) {
  if (!file) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function probeNativeCommanderd(file, { timeoutMs = 2_000, spawn = spawnSync } = {}) {
  if (!executable(file)) return { available: false, reason: 'native_binary_unavailable' };
  let result;
  try {
    result = spawn(file, [], {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
    });
  } catch {
    return { available: false, reason: 'native_binary_unusable' };
  }
  const output = `${result?.stdout || ''}
${result?.stderr || ''}`;
  if (result?.error || result?.status !== 2 || !output.includes('usage: commanderd')) {
    return { available: false, reason: 'native_binary_unusable' };
  }
  return { available: true, reason: null };
}

function sum(ledgers, kind, state) {
  return ledgers.reduce((total, ledger) => total + (ledger.counts?.[kind]?.[state] || 0), 0);
}

function buildRuntimeHealthSnapshot({
  persistenceConfigured,
  nativeConfigured,
  probe,
  ledgers,
  startupError,
}) {
  const nativeAvailable = Boolean(probe?.available);
  const ledgerErrors = ledgers.filter((ledger) => ['corrupt', 'wrong_device', 'invalid'].includes(ledger.status));
  const jobsLost = sum(ledgers, 'jobs', 'lost');
  const tasksLost = sum(ledgers, 'tasks', 'lost');
  const reasons = [];
  if (!nativeConfigured) reasons.push('native_execution_not_configured');
  if (nativeConfigured && !nativeAvailable) reasons.push(probe?.reason || 'native_binary_unavailable');
  if (!persistenceConfigured) reasons.push('runtime_persistence_disabled');
  if (ledgerErrors.length) reasons.push('runtime_ledger_invalid');
  if (startupError) reasons.push('runtime_initialization_failed');
  if (jobsLost + tasksLost > 0) reasons.push('lost_runtime_records');

  let status = 'healthy';
  if ((nativeConfigured && (!nativeAvailable || !persistenceConfigured)) || ledgerErrors.length || startupError) status = 'unhealthy';
  else if (reasons.length) status = 'degraded';

  return {
    status,
    ok: status !== 'unhealthy',
    execution_mode: nativeConfigured && nativeAvailable && persistenceConfigured && !startupError && !ledgerErrors.length
      ? 'native'
      : 'compatibility',
    native: { configured: nativeConfigured, available: nativeAvailable },
    persistence: {
      configured: persistenceConfigured,
      runtime_ledger: ledgers[0]?.status || 'disabled',
      native_run_ledger: ledgers[1]?.status || 'disabled',
      native_task_ledger: ledgers[2]?.status || 'disabled',
    },
    runtime: {
      jobs_running: sum(ledgers, 'jobs', 'running'),
      jobs_lost: jobsLost,
      tasks_running: sum(ledgers, 'tasks', 'running'),
      tasks_lost: tasksLost,
    },
    degraded_reasons: reasons,
  };
}

export function runtimeHealthSnapshot({
  deviceId,
  persistDir = null,
  nativeCommanderdPath = null,
  startupError = false,
  nativeProbe = null,
} = {}) {
  const persistenceConfigured = Boolean(persistDir);
  const nativeConfigured = Boolean(nativeCommanderdPath);
  const probe = nativeConfigured ? (nativeProbe || probeNativeCommanderd(nativeCommanderdPath)) : null;
  const ledgers = persistenceConfigured
    ? LEDGER_FILES.map((name) => summarizeLedger(path.join(persistDir, name), deviceId))
    : [];
  return buildRuntimeHealthSnapshot({
    persistenceConfigured,
    nativeConfigured,
    probe,
    ledgers,
    startupError,
  });
}

export async function runtimeHealthSnapshotAsync({
  deviceId,
  persistDir = null,
  nativeCommanderdPath = null,
  startupError = false,
  nativeProbe = null,
  cache = defaultRuntimeHealthCache,
  fsOps = fsPromises,
} = {}) {
  const persistenceConfigured = Boolean(persistDir);
  const nativeConfigured = Boolean(nativeCommanderdPath);
  const probe = nativeConfigured ? (nativeProbe || probeNativeCommanderd(nativeCommanderdPath)) : null;
  const ledgers = persistenceConfigured
    ? await Promise.all(
        LEDGER_FILES.map((name) =>
          summarizeLedgerAsync(path.join(persistDir, name), deviceId, { cache, fsOps })
        )
      )
    : [];
  return buildRuntimeHealthSnapshot({
    persistenceConfigured,
    nativeConfigured,
    probe,
    ledgers,
    startupError,
  });
}
