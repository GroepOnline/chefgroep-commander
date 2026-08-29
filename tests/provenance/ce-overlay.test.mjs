import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const OVERLAY_DIR = ".compound-engineering";
const TRACKED_CONFIG = path.join(OVERLAY_DIR, "config.yaml");
const TRACKED_EXAMPLE = path.join(OVERLAY_DIR, "config.local.example.yaml");
const LOCAL_CONFIG = path.join(OVERLAY_DIR, "config.local.yaml");
const EXPECTED_DOCS_ROOT = ".compound-engineering/artifacts";
const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".tmp",
  ".home-isolated",
]);

function git(args) {
  return spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
  });
}

function posixRel(rel) {
  return rel.split(path.sep).join("/");
}

function parseDocsRoot(text) {
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^docs_root\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[1];
    const inlineComment = value.search(/\s+#/);
    if (inlineComment >= 0) value = value.slice(0, inlineComment).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
}

function trackedConfigDocsRoot() {
  const abs = path.join(ROOT, TRACKED_CONFIG);
  assert.equal(
    fs.existsSync(abs),
    true,
    `${TRACKED_CONFIG} must exist (U2 tracked overlay)`
  );
  const docsRoot = parseDocsRoot(fs.readFileSync(abs, "utf8"));
  assert.equal(
    docsRoot !== undefined,
    true,
    `${TRACKED_CONFIG} must set an uncommented docs_root key`
  );
  return docsRoot;
}

function isPluginCachePath(rel) {
  return (
    rel.includes(".cursor/plugins/cache/") ||
    rel.endsWith(".cursor/plugins/cache")
  );
}

function isCopiedCeSkillPath(rel) {
  const parts = rel.split("/");
  return (
    parts.at(-1) === "SKILL.md" &&
    parts.length >= 2 &&
    /^ce-.+/.test(parts.at(-2))
  );
}

function isIgnored(relPath) {
  const result = git(["check-ignore", "-q", "--", relPath]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  assert.fail(
    `git check-ignore ${relPath} failed (${result.status}): ${result.stderr || result.stdout}`
  );
}

function listedPaths() {
  const result = git(["ls-files", "-z", "--"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.split("\0").filter(Boolean);
}

function walkRepoFiles(visit) {
  const stack = ["."];
  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = path.join(ROOT, relDir);
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "EACCES")) continue;
      throw err;
    }
    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      const rel = relDir === "." ? entry.name : path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(rel);
        continue;
      }
      visit({ rel: posixRel(rel), entry });
    }
  }
}

test("tracked config.yaml sets uncommented docs_root to overlay artifacts", () => {
  assert.equal(trackedConfigDocsRoot(), EXPECTED_DOCS_ROOT);
});

test("tracked config.yaml fail-closes CE babysit and Spiral pulse", () => {
  const text = fs.readFileSync(path.join(ROOT, TRACKED_CONFIG), "utf8");
  assert.match(text, /^auto_babysit\s*:\s*false\s*$/m);
  assert.match(text, /^pulse_product_name\s*:\s*ChefGroep Commander\s*$/m);
  assert.doesNotMatch(text, /^pulse_product_name\s*:\s*Spiral/m);
  assert.doesNotMatch(text, /^pulse_analytics_source\s*:/m);
});

test("tracked config.yaml does not farm ce-work to grok-cli or cursor-agent", () => {
  const text = fs.readFileSync(path.join(ROOT, TRACKED_CONFIG), "utf8");
  const live = text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed && !trimmed.startsWith("#");
    })
    .join("\n");
  assert.match(text, /^work_engine_mode\s*:\s*off\s*$/m);
  assert.doesNotMatch(live, /^\s*-\s*harness:\s*grok\s*$/m);
  assert.doesNotMatch(live, /^cross_model_peer\s*:/m);
  assert.doesNotMatch(live, /cursor-grok/);
});

test("AGENTS.md fences Pi off the Cursor plugin and Task slugs", () => {
  const text = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
  assert.match(text, /Pi, Codex, and Claude never enable it/);
  assert.match(text, /never spawn `cursor-agent`/);
  assert.match(text, /never copy Cursor Task slugs \(`cursor-grok-\*`\)/);
  assert.match(text, /\/principle` → `principle-meta`/);
});

test("project CE satellite is ChefGroep-stamped and does not farm grok-cli", () => {
  const rel = ".cursor/skills/chefgroep-commander-compound-engineering/SKILL.md";
  const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
  assert.match(text, /^extends:\s*compound-engineering-meta\s*$/m);
  assert.match(text, /work_engine_mode: off/);
  assert.match(text, /principle-meta/);
  assert.match(text, /`harness: grok` is grok-cli/);
  assert.doesNotMatch(text, /prefer grok, then Cursor composer/i);
  assert.doesNotMatch(text, /^\s*-\s*harness:\s*grok\s*$/m);
  const lines = text.split(/\r?\n/).length;
  assert.ok(lines <= 80, `${rel} is ${lines} lines (satellite max 80)`);
});

test("tracked config.local.example.yaml exists and is trackable", () => {
  const abs = path.join(ROOT, TRACKED_EXAMPLE);
  assert.equal(fs.existsSync(abs), true, `${TRACKED_EXAMPLE} must exist`);
  assert.equal(fs.statSync(abs).isFile(), true);
  assert.equal(
    isIgnored(TRACKED_EXAMPLE),
    false,
    `${TRACKED_EXAMPLE} must not match gitignore`
  );
});

test("tracked config.yaml is trackable (overlay dir itself is not ignored)", () => {
  assert.equal(isIgnored(TRACKED_CONFIG), false);
  assert.equal(isIgnored(OVERLAY_DIR), false);
  assert.equal(isIgnored(`${OVERLAY_DIR}/`), false);
});

test("local config.yaml path is gitignored", () => {
  assert.equal(isIgnored(LOCAL_CONFIG), true);
});

test("local config.yaml is untracked even when present on disk", () => {
  const listed = listedPaths();
  assert.equal(
    listed.includes(LOCAL_CONFIG),
    false,
    `${LOCAL_CONFIG} must not be in the git index`
  );

  const status = git([
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--ignored=matching",
    "--",
    LOCAL_CONFIG,
  ]);
  assert.equal(status.status, 0, status.stderr || status.stdout);
  const lines = status.stdout.split("\n").filter(Boolean);
  for (const line of lines) {
    assert.doesNotMatch(
      line,
      /^\?\?/,
      `${LOCAL_CONFIG} must not appear as untracked (gitignore failed): ${line}`
    );
    assert.doesNotMatch(
      line,
      /^[MADRC]/,
      `${LOCAL_CONFIG} must not be staged or tracked: ${line}`
    );
  }
  if (fs.existsSync(path.join(ROOT, LOCAL_CONFIG))) {
    assert.equal(
      lines.some(
        (line) => line.startsWith("!!") && line.includes(LOCAL_CONFIG)
      ),
      true,
      `${LOCAL_CONFIG} exists on disk so git status --ignored=matching must report it as ignored`
    );
  }
});

test("working tree and git index have no plugin-cache paths or copied ce-* skill bodies", () => {
  const cacheHits = [];
  const copied = [];
  walkRepoFiles(({ rel, entry }) => {
    if (isPluginCachePath(rel)) cacheHits.push(rel);
    if (entry.isSymbolicLink() || !entry.isFile()) return;
    if (isCopiedCeSkillPath(rel)) copied.push(rel);
  });
  assert.deepEqual(
    cacheHits,
    [],
    `plugin-cache paths in the working tree: ${cacheHits.join(", ")}`
  );
  assert.deepEqual(
    copied,
    [],
    `copied ce-* SKILL.md files: ${copied.join(", ")}`
  );

  const indexedCache = [];
  const indexedSkills = [];
  for (const rel of listedPaths()) {
    if (isPluginCachePath(rel)) indexedCache.push(rel);
    if (isCopiedCeSkillPath(rel)) indexedSkills.push(rel);
  }
  assert.deepEqual(
    indexedCache,
    [],
    `plugin-cache paths in the git index: ${indexedCache.join(", ")}`
  );
  assert.deepEqual(
    indexedSkills,
    [],
    `ce-* SKILL.md paths in the git index: ${indexedSkills.join(", ")}`
  );
});
