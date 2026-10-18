#!/bin/sh
set -eu

# The media source may be in a checkout, linked worktree or CI directory.
WORK=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
NODE="$WORK/node_modules/node-linux-x64/bin/node"
# Resolve the installed package bin shim, not a private version-specific path.
CLI="$WORK/node_modules/.bin/hyperframes"
if [ ! -x "$NODE" ] || [ ! -f "$CLI" ] || [ ! -f "$WORK/loopback-only.cjs" ]; then
  printf '%s\n' 'Missing isolated wiki-video dependencies. Run npm ci --ignore-scripts --no-audit --no-fund in the video directory.' >&2
  exit 1
fi
mkdir -p "$WORK/.home" "$WORK/.tmp" "$WORK/.cache"
cd "$WORK"
exec env -i HOME="$WORK/.home" PATH="$WORK/node_modules/node-linux-x64/bin:/usr/bin:/bin" TMPDIR="$WORK/.tmp" XDG_CACHE_HOME="$WORK/.cache" DO_NOT_TRACK=1 NODE_OPTIONS="--require=$WORK/loopback-only.cjs" "$NODE" "$CLI" "$@"
