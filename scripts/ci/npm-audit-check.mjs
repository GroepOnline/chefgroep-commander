#!/usr/bin/env node
// Dependency vulnerability gate with a time-boxed advisory allowlist.
//
// Runs `npm audit --json --audit-level=high` in the given directory (default
// cwd), collects every advisory id (GHSA or npm source id) behind
// high/critical vulnerabilities, and fails unless each id is allowlisted in
// scripts/ci/audit-allowlist.json with a matching package, a reported severity
// no higher than the allowlisted ceiling, and a non-expired `expires` date.
// New, expired, unreadable or unrecognized advisories fail closed, exactly
// like a bare `npm audit --audit-level=high` would.
//
// Usage: node scripts/ci/npm-audit-check.mjs [package-dir]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEVERITY_ORDER = ['info', 'low', 'moderate', 'high', 'critical'];

function advisoryId(via) {
  const url = typeof via.url === 'string' ? via.url : '';
  const match = url.match(/GHSA-[0-9a-z]+-[0-9a-z]+-[0-9a-z]+/i);
  if (match) return match[0];
  if (typeof via.source === 'string' && via.source.trim()) return via.source;
  if (typeof via.source === 'number' && Number.isFinite(via.source)) return String(via.source);
  return null;
}

export function collectAdvisoryIds(report, minSeverity = 'high') {
  const minRank = SEVERITY_ORDER.indexOf(minSeverity);
  const ids = new Map(); // advisory id -> { packages: Set, severity: highest reported }
  const vulns = report?.vulnerabilities ?? {};
  for (const [name, vuln] of Object.entries(vulns)) {
    const vulnRank = SEVERITY_ORDER.indexOf(vuln.severity ?? 'info');
    // Recognised severities below the bar are skipped; an unrecognised
    // severity is treated as the highest rank, never as absent.
    if (vulnRank >= 0 && vulnRank < minRank) continue;
    const baseRank = vulnRank < 0 ? SEVERITY_ORDER.length - 1 : vulnRank;
    for (const via of vuln.via ?? []) {
      if (typeof via !== 'object' || via === null) continue;
      // Non-GHSA advisories keep their npm source id: unrecognized entries
      // stay blockers instead of being silently dropped.
      const id = advisoryId(via);
      if (!id) continue;
      const pkg = typeof via.name === 'string' ? via.name : name;
      // The advisory's own severity is authoritative; a via entry that omits
      // it or carries an unknown value inherits the vulnerability severity,
      // which the rank handling above already validated.
      const viaRank = SEVERITY_ORDER.indexOf(via.severity);
      const sevRank = viaRank >= 0 ? viaRank : baseRank;
      const severity = SEVERITY_ORDER[sevRank];
      const cur = ids.get(id);
      if (!cur) {
        ids.set(id, { packages: new Set([pkg]), severity });
      } else {
        cur.packages.add(pkg);
        if (sevRank > SEVERITY_ORDER.indexOf(cur.severity)) cur.severity = severity;
      }
    }
  }
  return ids;
}

/** True when any high/critical advisory cannot be identified. */
export function hasUnreadableHighAdvisory(report, minSeverity = 'high') {
  const minRank = SEVERITY_ORDER.indexOf(minSeverity);
  const vulnerabilities = report?.vulnerabilities ?? {};
  function readable(name, visiting = new Set()) {
    if (visiting.has(name)) return false;
    const via = vulnerabilities[name]?.via;
    if (!Array.isArray(via) || via.length === 0) return false;
    const next = new Set([...visiting, name]);
    return via.every((entry) => {
      if (typeof entry === 'string') return readable(entry, next);
      return entry !== null && typeof entry === 'object' && advisoryId(entry) !== null;
    });
  }
  return Object.entries(vulnerabilities).some(([name, vuln]) => {
    const rank = SEVERITY_ORDER.indexOf(vuln.severity ?? 'info');
    return (rank < 0 || rank >= minRank) && !readable(name);
  });
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function loadAllowlist(path) {
  const entries = JSON.parse(readFileSync(path, 'utf8')).advisories ?? [];
  const today = new Date().toISOString().slice(0, 10);
  return new Map(
    entries.map((e) => [
      e.id,
      {
        packages: new Set(Array.isArray(e.package) ? e.package : [e.package]),
        severity: e.severity ?? 'high',
        reason: e.reason ?? '',
        expires: e.expires,
        expired: !(isCalendarDate(e.expires) && e.expires >= today),
      },
    ])
  );
}

export function unallowedIds(ghsaToPkgs, allowlist) {
  const blocked = [];
  for (const [id, info] of ghsaToPkgs) {
    const entry = allowlist.get(id);
    const pkgs = [...info.packages];
    if (!entry || entry.expired || !pkgs.every((p) => entry.packages.has(p))) {
      blocked.push({
        id,
        pkgs,
        reason: entry?.expired ? 'allowlist entry expired' : 'not allowlisted',
      });
      continue;
    }
    // The allowlist approves suppression only up to its recorded severity: an
    // advisory re-rated higher must block again instead of riding the exception.
    const reportRank = SEVERITY_ORDER.indexOf(info.severity);
    const allowedRank = SEVERITY_ORDER.indexOf(entry.severity ?? '');
    if (reportRank < 0 || reportRank > allowedRank) {
      blocked.push({
        id,
        pkgs,
        reason: `severity ${info.severity ?? 'unknown'} exceeds allowlisted ${entry.severity}`,
      });
    }
  }
  return blocked;
}

export function runAudit(dir) {
  try {
    const out = execFileSync('npm', ['audit', '--json', '--audit-level=high'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { report: JSON.parse(out), exitCode: 0 };
  } catch (err) {
    const out = err.stdout?.toString() ?? '';
    try {
      return { report: JSON.parse(out), exitCode: err.status ?? 1 };
    } catch {
      process.stderr.write(out + (err.stderr?.toString() ?? ''));
      process.exit(2);
    }
  }
}

function main() {
  const dir = process.argv[2] ? join(process.cwd(), process.argv[2]) : repoRoot;
  const { report, exitCode } = runAudit(dir);
  if (
    report?.error ||
    !report?.vulnerabilities ||
    typeof report.vulnerabilities !== 'object' ||
    (exitCode !== 0 && Object.keys(report.vulnerabilities).length === 0)
  ) {
    console.error(`npm-audit-check: audit failed (exit=${exitCode}) in ${dir}`);
    process.exit(2);
  }
  if (hasUnreadableHighAdvisory(report)) {
    console.error(`npm-audit-check: high/critical advisory with no readable id in ${dir}`);
    process.exit(2);
  }
  const ids = collectAdvisoryIds(report);
  if (ids.size === 0) {
    console.log(`npm-audit-check: clean (no high/critical advisories) in ${dir}`);
    return;
  }
  const allowlist = loadAllowlist(join(repoRoot, 'scripts/ci/audit-allowlist.json'));
  const blocked = unallowedIds(ids, allowlist);
  const allowed = [...ids.keys()].filter((id) => !blocked.some((b) => b.id === id));
  for (const id of allowed) {
    const e = allowlist.get(id);
    console.log(
      `npm-audit-check: allowlisted ${id} (expires ${e.expires}) — ${e.reason.slice(0, 120)}`
    );
  }
  if (blocked.length) {
    for (const b of blocked) {
      console.error(`npm-audit-check: BLOCKED ${b.id} via ${b.pkgs.join(', ')} — ${b.reason}`);
    }
    process.exit(1);
  }
  console.log(
    `npm-audit-check: ${allowed.length} advisory(ies) allowlisted, gate passed in ${dir}`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
