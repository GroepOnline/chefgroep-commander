import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = fs.readFileSync(
  path.join(ROOT, '.github/workflows/wiki-video-render-smoke.yml'),
  'utf8'
);
const renderer = fs.readFileSync(
  path.join(ROOT, '.factory/video/wiki/chefgroep-commander/render.mjs'),
  'utf8'
);
const launcher = fs.readFileSync(
  path.join(ROOT, '.factory/video/wiki/chefgroep-commander/hf.sh'),
  'utf8'
);
const chromiumLibs = fs.readFileSync(
  path.join(ROOT, 'scripts/ci/install-chromium-libs.sh'),
  'utf8'
);

test('media render runs on pull requests and only on OCI runner groups', () => {
  assert.match(
    workflow,
    /^  pull_request:\n    paths:\n      - '\.factory\/video\/wiki\/chefgroep-commander\/\*\*'/m
  );
  assert.match(workflow, /oci-primary/);
  assert.match(workflow, /oci-shared-fallback/);
  assert.match(workflow, /vars\.COMMANDER_RENDER_RUNNER/);
  assert.match(workflow, /chefgroep-ci-ephemeral/);
  assert.match(workflow, /chefgroep-ci-oci/);
  assert.doesNotMatch(workflow, /github\.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(workflow, /\b(ubuntu|windows|macos)-(latest|\d)/);
  assert.doesNotMatch(workflow, /--with-deps/);
  assert.doesNotMatch(workflow, /sudo\s+/);
});

test('render job installs and verifies a pinned rootless FFmpeg toolchain', () => {
  assert.match(workflow, /FFMPEG_SHA256: [0-9a-f]{64}/);
  assert.match(workflow, /sha256sum --check --status/);
  assert.match(workflow, /--strip-components=2/);
  assert.match(workflow, /node_modules\/node-linux-x64\/bin/);
  assert.match(workflow, /ln -sf "\$DEST\/ffmpeg"/);
  assert.match(workflow, /ln -sf "\$DEST\/ffprobe"/);
});

test('headless Chromium install is rootless and the sandbox exception is explicit', () => {
  assert.match(workflow, /playwright@1\.64\.1 install chromium/);
  assert.match(workflow, /VIDEO_BROWSER_NO_SANDBOX=1/);
  assert.match(renderer, /process\.env\.VIDEO_BROWSER_NO_SANDBOX === '1'/);
  assert.match(launcher, /VIDEO_BROWSER_NO_SANDBOX="\$\{VIDEO_BROWSER_NO_SANDBOX:-\}"/);
});

test('Chromium runtime libraries are provisioned rootlessly for the disposable worker', () => {
  assert.match(workflow, /Install pinned Chromium system libraries rootlessly/);
  assert.match(workflow, /bash scripts\/ci\/install-chromium-libs\.sh "\$VIDEO_BROWSER_BIN"/);
  assert.match(workflow, /LD_LIBRARY_PATH=%s/);
  // Mirror assertions are line-anchored regexes on the exact "base|security"
  // pair the installer tries. An unanchored URL pattern matches anywhere, and a
  // hostname substring check matches a host that merely embeds the mirror;
  // CodeQL flags both (missing-regexp-anchor, incomplete-url-substring-sanitization).
  assert.match(
    chromiumLibs,
    /^.*"https:\/\/archive\.ubuntu\.com\/ubuntu\|https:\/\/security\.ubuntu\.com\/ubuntu".*$/m
  );
  assert.match(
    chromiumLibs,
    /^.*"https:\/\/azure\.archive\.ubuntu\.com\/ubuntu\|https:\/\/security\.ubuntu\.com\/ubuntu".*$/m
  );
  assert.match(
    chromiumLibs,
    /^.*"https:\/\/mirrors\.edge\.kernel\.org\/ubuntu\|https:\/\/mirrors\.edge\.kernel\.org\/ubuntu".*$/m
  );
  assert.match(chromiumLibs, /apt-get "\$\{APT_OPTS\[@\]\}" update/);
  assert.match(chromiumLibs, /apt-get "\$\{APT_OPTS\[@\]\}" download/);
  assert.match(chromiumLibs, /dpkg-deb --extract/);
  assert.match(chromiumLibs, /ldd "\$BROWSER"/);
  assert.match(chromiumLibs, /LD_LIBRARY_PATH="\$SHIM"/);
  assert.doesNotMatch(chromiumLibs, /sudo\s+/);
  assert.match(launcher, /LD_LIBRARY_PATH="\$\{LD_LIBRARY_PATH:-\}"/);
});

const codeqlWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
test('approved oversized security PRs are included in CodeQL independent of which size limit is exceeded', () => {
  assert.match(codeqlWorkflow, /\(\(github\.event\.pull_request\.changed_files <= 50.*github\.event\.pull_request\.deletions <= 2000\) \|\| contains\(github\.event\.pull_request\.labels\.\*\.name, 'ci:oversize-approved'\)\)/);
  assert.match(codeqlWorkflow, /types: \[opened, synchronize, reopened, ready_for_review, labeled, unlabeled, edited\]/);
});
