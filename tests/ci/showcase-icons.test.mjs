import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const showcase = fileURLToPath(new URL('../../.opencode/showcase/', import.meta.url));
const html = readFileSync(join(showcase, 'index.html'), 'utf8');
const svgFiles = readdirSync(showcase).filter((file) => file.endsWith('.svg')).sort();
const references = [...html.matchAll(/data-svg="([a-z0-9-]+)"/g)].map((match) => match[1]);

test('showcase provides each SVG exactly once in both light and dark themes', () => {
  assert.equal(references.length, svgFiles.length * 2);
  for (const file of svgFiles) {
    assert.equal(references.filter((name) => `${name}.svg` === file).length, 2, file);
  }
  assert.deepEqual([...new Set(references)].sort(), svgFiles.map((file) => file.slice(0, -4)));
});

test('all Commander icons preserve the same themeable and accessible vector contract', () => {
  assert.ok(svgFiles.length >= 14, 'the Commander mark and feature icons must all be included');
  for (const file of svgFiles) {
    const svg = readFileSync(join(showcase, file), 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24"/);
    assert.match(svg, /stroke="currentColor"/);
    assert.match(svg, /stroke-width="1\.65"/);
    assert.match(svg, /aria-hidden="true" focusable="false"/);
    assert.match(svg, /<\/svg>\s*$/);
    assert.doesNotMatch(svg, /<(?:script|foreignObject|image|use|style)\b/i);
    assert.doesNotMatch(svg, /(?:\bon[a-z]+\s*=|\bhref\s*=|url\s*\(|<\!DOCTYPE)/i);
    assert.ok(Buffer.byteLength(svg) < 2000, `${file} is unexpectedly large`);
  }
});
