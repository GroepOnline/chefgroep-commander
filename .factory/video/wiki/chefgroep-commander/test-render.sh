#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM
command -v ffprobe >/dev/null || { echo "ffprobe required" >&2; exit 1; }
sh "$ROOT/hf.sh" render -o "$TMP/actual.mp4" --duration 1 --fps 12 --no-audio
ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate -show_entries format=duration,size -of json "$TMP/actual.mp4" > "$TMP/probe.json"
node - "$TMP/probe.json" <<'NODE'
const fs = require('fs');
const assert = require('assert');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const stream = data.streams.find(s => s.codec_name === 'h264');
assert(stream, 'render produced no H.264 stream');
assert.strictEqual(stream.width, 1280);
assert.strictEqual(stream.height, 720);
assert.strictEqual(stream.r_frame_rate, '12/1');
assert(Number(data.format.duration) >= 0.99 && Number(data.format.duration) <= 1.02);
assert(Number(data.format.size) > 5000);
console.log('WIKI_VIDEO_REAL_RENDER_VERIFIED ' + JSON.stringify({stream,format:data.format}));
NODE
