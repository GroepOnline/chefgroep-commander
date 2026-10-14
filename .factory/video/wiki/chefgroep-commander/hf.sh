#!/bin/sh
set -eu
WORK=/home/joep/Code/GroepOnline/chefgroep-commander/.factory/video/wiki/chefgroep-commander
cd "$WORK"
exec env -i HOME="$WORK/.home" PATH="$WORK/node_modules/node-linux-x64/bin:/usr/bin:/bin" TMPDIR="$WORK/.tmp" XDG_CACHE_HOME="$WORK/.cache" DO_NOT_TRACK=1 NODE_OPTIONS="--require=$WORK/loopback-only.cjs" "$WORK/node_modules/node-linux-x64/bin/node" "$WORK/node_modules/hyperframes/dist/cli.js" "$@"
