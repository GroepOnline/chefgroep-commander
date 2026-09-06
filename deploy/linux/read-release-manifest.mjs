#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('usage: read-release-manifest.mjs MANIFEST.json');
  process.exit(2);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  process.exit(2);
}

if (manifest.product !== 'chefgroep-commander' || ![1, 2].includes(manifest.schema_version)) {
  process.exit(2);
}
if (manifest.schema_version === 2 && manifest.artifact_format !== 'runtime-native-tar-gzip-v2') {
  process.exit(2);
}

const native = manifest.schema_version === 2;
const fields = {
  schema_version: manifest.schema_version,
  git_sha: manifest.git_sha || '',
  artifact_format: manifest.artifact_format || '',
  native_target: manifest.native_target || '',
  commanderd_path: manifest.commanderd_path || '',
  commanderd_sha256: manifest.commanderd_sha256 || '',
  linux_glibc_required: manifest.linux_glibc_required || '',
  native_build_image: manifest.native_build_image || '',
  native_build_backend: manifest.native_build_backend || '',
  native_zig_version: manifest.native_zig_version || '',
  native_cargo_zigbuild_version: manifest.native_cargo_zigbuild_version || '',
  native_zig_target: manifest.native_zig_target || '',
  profile: native ? 'native' : 'source',
};

for (const [key, value] of Object.entries(fields)) {
  process.stdout.write(`${key}=${value}\n`);
}
