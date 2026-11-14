import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../.opencode/showcase/index.html', import.meta.url), 'utf8');
const script = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'showcase loader script exists');

async function load(fetchImpl) {
  const icons = Array.from({ length: 3 }, (_, i) => ({
    dataset: { svg: `icon-${i}` },
    innerHTML: '',
    textContent: '',
    title: '',
  }));
  const notices = [];
  const document = {
    querySelectorAll: () => icons,
    createElement: () => ({
      setAttribute(name, value) { this[name] = value; },
    }),
    body: { prepend: (notice) => notices.push(notice) },
  };
  await vm.runInNewContext(script, { document, fetch: fetchImpl });
  return { icons, notices };
}

test('showcase fills every icon when SVG loading succeeds', async () => {
  const { icons, notices } = await load(async () => ({
    ok: true,
    text: async () => '<svg><path/></svg>',
  }));
  assert.equal(notices.length, 0);
  assert.ok(icons.every((icon) => icon.innerHTML.includes('<svg>')));
});

test('showcase makes file:// and failed SVG loads visible with HTTP instructions', async () => {
  const { icons, notices } = await load(async (name) => {
    if (name === 'icon-1.svg') throw new TypeError('Failed to fetch');
    return { ok: true, text: async () => '<svg/>' };
  });
  assert.equal(icons[1].textContent, '!');
  assert.equal(icons[1].title, 'SVG preview unavailable');
  assert.equal(icons[0].innerHTML, '<svg/>');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].role, 'alert');
  assert.match(notices[0].textContent, /over HTTP.*file:\/\//);
});
