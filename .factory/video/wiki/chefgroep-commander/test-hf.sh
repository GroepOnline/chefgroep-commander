#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT HUP INT TERM
WORK="$SCRATCH/wiki video fixture"
mkdir -p "$WORK/node_modules/node-linux-x64/bin" "$WORK/node_modules/.bin" "$WORK/node_modules/hyperframes/bin"
cp "$ROOT/hf.sh" "$WORK/hf.sh"
cp "$ROOT/loopback-only.cjs" "$WORK/loopback-only.cjs"
printf '%s\n' '// CLI fixture' > "$WORK/node_modules/hyperframes/bin/hyperframes.mjs"
ln -s ../hyperframes/bin/hyperframes.mjs "$WORK/node_modules/.bin/hyperframes"
cat > "$WORK/node_modules/node-linux-x64/bin/node" <<'NODE'
#!/bin/sh
printf 'cwd=%s\n' "$(pwd -P)"
printf 'home=%s\n' "$HOME"
printf 'tmp=%s\n' "$TMPDIR"
printf 'cache=%s\n' "$XDG_CACHE_HOME"
printf 'node_options=%s\n' "$NODE_OPTIONS"
printf 'argument1=%s\n' "$1"
printf 'argument2=%s\n' "$2"
printf 'secret_marker=%s\n' "${COMMANDER_TEST_SECRET_MARKER-absent}"
NODE
chmod +x "$WORK/node_modules/node-linux-x64/bin/node"
OUTPUT=$(cd / && COMMANDER_TEST_SECRET_MARKER=should-not-be-in-child sh "$WORK/hf.sh" doctor)
for expected in \
  "cwd=$WORK" \
  "home=$WORK/.home" \
  "tmp=$WORK/.tmp" \
  "cache=$WORK/.cache" \
  "node_options=--require=$WORK/loopback-only.cjs" \
  "argument1=$WORK/node_modules/.bin/hyperframes" \
  "argument2=doctor" \
  "secret_marker=absent"; do
  printf '%s\n' "$OUTPUT" | grep -Fx -- "$expected" >/dev/null || {
    printf 'Missing expected launcher behavior: %s\n%s\n' "$expected" "$OUTPUT" >&2
    exit 1
  }
done
[ -d "$WORK/.home" ] && [ -d "$WORK/.tmp" ] && [ -d "$WORK/.cache" ]
rm "$WORK/node_modules/node-linux-x64/bin/node"
if (cd / && sh "$WORK/hf.sh" doctor >/dev/null 2>&1); then
  printf '%s\n' 'Launcher failed open when its pinned executable was missing' >&2
  exit 1
fi
printf '%s\n' 'WIKI_VIDEO_LAUNCHER_PORTABLE_AND_ISOLATED'
