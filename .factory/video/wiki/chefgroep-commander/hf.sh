#!/bin/sh
set -eu
WORK=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
NODE="$WORK/node_modules/node-linux-x64/bin/node"
RENDER="$WORK/render.mjs"
if [ ! -x "$NODE" ] || [ ! -f "$RENDER" ] || [ ! -f "$WORK/loopback-only.cjs" ]; then
  printf '%s\n' 'Missing isolated wiki-video dependencies. Run npm ci --ignore-scripts --no-audit --no-fund in the video directory.' >&2
  exit 1
fi
# Browser is the sole user-supplied runtime override accepted by the sandbox.
BROWSER=$(printenv VIDEO_BROWSER_BIN 2>/dev/null || true)
if [ -z "$BROWSER" ]; then
  for name in chromium chromium-browser google-chrome brave-browser; do
    BROWSER=$(command -v "$name" 2>/dev/null || true)
    [ -z "$BROWSER" ] || break
  done
fi
case "$BROWSER" in /*|"") : ;; *) BROWSER="" ;; esac
mkdir -p "$WORK/.home" "$WORK/.tmp" "$WORK/.cache"
cd "$WORK"
exec env -i \
  HOME="$WORK/.home" \
  PATH="$WORK/node_modules/node-linux-x64/bin:/usr/bin:/bin" \
  TMPDIR="$WORK/.tmp" \
  XDG_CACHE_HOME="$WORK/.cache" \
  DO_NOT_TRACK=1 \
  VIDEO_BROWSER_BIN="$BROWSER" \
  VIDEO_BROWSER_NO_SANDBOX="${VIDEO_BROWSER_NO_SANDBOX:-}" \
  LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}" \
  NODE_OPTIONS="--require=$WORK/loopback-only.cjs" \
  "$NODE" "$RENDER" "$@"
