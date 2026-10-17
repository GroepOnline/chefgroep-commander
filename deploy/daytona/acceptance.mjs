#!/usr/bin/env node
// Authenticated Daytona CLI only; CDP and X11 stay on sandbox loopback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const pages = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = pages.find(
  (p) => p.type === 'page' && p.url.startsWith('file:///opt/chefgroep/cua/acceptance.html')
);
assert.ok(page, 'expected exact offline browser fixture');
const ws = new WebSocket(page.webSocketDebuggerUrl),
  pending = new Map();
let next = 1;
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error('CDP connection refused'));
});
ws.onmessage = (event) => {
  const m = JSON.parse(event.data);
  if (!m.id) return;
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
};
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evalExpr = async (expression) => {
  const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!r.exceptionDetails, JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
// Reentrant acceptance: a previous successful title must not short-circuit proof.
await call('Page.navigate', { url: 'file:///opt/chefgroep/cua/acceptance.html' });
let ready = false;
for (let i = 0; i < 30; i++) {
  try {
    ready = await evalExpr('document.readyState==="complete" && document.title==="CUA READY"');
  } catch {}
  if (ready) break;
  await new Promise((r) => setTimeout(r, 100));
}
assert.ok(ready, 'browser did not navigate to fresh acceptance page');
const info = await evalExpr(
  "(()=>{const r=(id)=>{const z=document.getElementById(id).getBoundingClientRect();return{x:Math.floor(z.x+z.width/2),y:Math.floor(z.y+z.height/2)}};return{input:r('payload'),button:r('apply'),screenX:window.screenX,screenY:window.screenY,chromeY:window.outerHeight-window.innerHeight,title:document.title};})()"
);
assert.equal(info.title, 'CUA READY');
const x = info.screenX,
  y = info.screenY + info.chromeY;
const cmd = (...args) =>
  execFileSync('xdotool', args, {
    env: { ...process.env, DISPLAY: ':99' },
    encoding: 'utf8',
    timeout: 10000,
  });
cmd('mousemove', String(x + info.input.x), String(y + info.input.y));
cmd('click', '1');
cmd('type', '--clearmodifiers', '--delay', '40', 'CHEFGROEP CUA PASS');
const typed = await evalExpr('document.getElementById("payload").value');
assert.equal(typed, 'CHEFGROEP CUA PASS', 'actual X11 keyboard input must change browser state');
cmd('mousemove', String(x + info.button.x), String(y + info.button.y));
cmd('click', '1');
await new Promise((r) => setTimeout(r, 650));
const status = await evalExpr(
  '({title:document.title,value:document.getElementById("payload").value,view:document.getElementById("state").textContent})'
);
assert.deepEqual(status, {
  title: 'CUA VERIFIED CHEFGROEP',
  value: 'CHEFGROEP CUA PASS',
  view: 'VERIFIED: CHEFGROEP CUA PASS',
});
execFileSync('scrot', ['-d', '1', '/tmp/cua-after.png'], {
  env: { ...process.env, DISPLAY: ':99' },
});
const sha = execFileSync('sha256sum', ['/tmp/cua-after.png'], { encoding: 'utf8' })
  .trim()
  .split(' ')[0];
console.log(
  JSON.stringify(
    {
      ok: true,
      navigation: page.url,
      screenshot: '/tmp/cua-after.png',
      sha256: sha,
      mouseClick: { x: x + info.button.x, y: y + info.button.y },
      keyboardType: typed,
      postcondition: status,
    },
    null,
    2
  )
);
ws.close();
