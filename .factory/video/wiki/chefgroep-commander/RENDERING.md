# Commander wiki video: offline rendering

This is an isolated development-media project, never part of the Commander gateway runtime.

## License-policy decision

The prior hyperframes@0.8.169 npm package declares Apache-2.0 at package level, but bundles dist/studio/assets/index-D9CDX_Rr.js with a Vanilagy/Mediabunny Mozilla Public License 2.0 header. Socket correctly reports an organization policy violation for that specific bundled asset. The studio frontend is unnecessary for the headless GSAP composition, but a normal Hyperframes npm install always contains it. This PR removes the entire dependency, rather than ignoring the alert or inventing a license exception.

The replacement uses playwright-core (Apache-2.0) to capture the checked-in HTML/GSAP composition, plus the host's FFmpeg to encode H.264 MP4. Neither the browser nor FFmpeg is redistributed in the npm graph. The replacement preserves the source composition, dimensions, timeline sampling, and optional narration; it intentionally does not implement Hyperframes Studio, preview, inspect, or its other commands.

## Usage

On Linux, install Chromium, Chrome or Brave, and FFmpeg/ffprobe. In this directory:

    npm ci --ignore-scripts --no-audit --no-fund
    sh hf.sh doctor
    sh test-hf.sh
    sh test-render.sh
    sh hf.sh render -o out/new-render.mp4

Set VIDEO_BROWSER_BIN to an absolute browser executable if it is not on PATH. The launcher passes only that browser path into a minimal scrubbed runtime environment. Browser HTTP(S) requests are blocked during capture; fonts/scripts are loaded from local repository files. The launcher exits before capture unless the browser path exists, and `VIDEO_BROWSER_NO_SANDBOX=1` is only needed on disposable CI workers without a usable Chromium sandbox.

## CI rendering

`.github/workflows/wiki-video-render-smoke.yml` runs the real H.264 render on our own ephemeral OCI runners, both for pull requests that touch this directory and for manual dispatch. The worker has no preinstalled media toolchain, so the job downloads a pinned, SHA-256-verified FFmpeg/ffprobe build into `RUNNER_TEMP`, installs the pinned Playwright Chromium and its runtime libraries rootlessly, and exposes both to the isolated launcher. It does not use GitHub-hosted runners, `sudo`, Docker, or `--with-deps`.

If the dedicated `commander-ci-ephemeral` queue is unavailable, dispatch the exact branch head with `-f runner=oci-shared-fallback`. That selects the admitted shared OCI ephemeral group; pull requests always use the dedicated group.

Options: --start, --duration, --fps, -c, and --no-audio allow bounded exports. Full rendering uses the Git LFS-managed assets/narration-normalized.wav; run git lfs pull before rendering if the file is a pointer. test-render.sh renders one second of the *actual* repo composition, with narration disabled, and asserts codec, dimensions, framerate, duration, and output bytes using ffprobe.

The legacy hf.sh command name is kept for callers, but only the render and doctor commands are supported. compose.py now writes video-render.json, with no Hyperframes-specific schema.
