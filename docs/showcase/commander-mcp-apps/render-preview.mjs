import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createAppSurface,
  DEVICES_UI_URI,
  WORKSPACE_UI_URI,
} from '../../../packages/gateway/src/app-surface.mjs';

const root = process.env.COMMANDER_PREVIEW_ROOT ?? process.cwd();
const modulePath = process.env.COMMANDER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.COMMANDER_TEST_BROWSER;
if (!modulePath || !executablePath)
  throw new Error('Use an explicitly installed Playwright module and browser.');
const { chromium } = await import(pathToFileURL(modulePath).href);
const destination = path.join(root, 'docs/showcase/commander-mcp-apps');
await mkdir(destination, { recursive: true });
const inputs = {
  workspace: {
    device_id: 'preview-device-with-an-explicit-stable-device-identifier',
    workspace: {
      root: '/work/example-project',
      workspace_id: 'ws_' + '1'.repeat(32),
      fingerprint: 'b'.repeat(64),
      head_sha: '1234567890abcdef1234567890abcdef12345678',
      dirty: false,
    },
  },
  devices: {
    devices: [
      {
        device_id: 'preview-device-with-an-explicit-stable-device-identifier',
        route_eligibility: 'eligible',
        health: 'healthy',
      },
      { device_id: 'preview-macos-offline', route_eligibility: 'ineligible', health: 'offline' },
    ],
  },
};
const evidence = [];
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--disable-background-networking', '--disable-component-update'],
});
try {
  const surface = createAppSurface({ bearerToken: 'preview-token' });
  const uris = { workspace: WORKSPACE_UI_URI, devices: DEVICES_UI_URI };
  for (const [view, snapshot] of Object.entries(inputs)) {
    const sourcePath = 'packages/gateway/ui/' + view + '.html';
    const html = surface.read(uris[view]).contents[0].text;
    for (const [label, width, height, theme] of [
      ['desktop', 960, 620, 'light'],
      ['mobile', 390, 844, 'dark'],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: theme,
        reducedMotion: 'reduce',
        locale: 'en-US',
      });
      const requests = [];
      await context.route('**/*', (route) => {
        requests.push(route.request().url());
        return route.abort();
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setContent(
        '<!doctype html><meta charset="utf-8"><title>Commander source preview</title><style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#f2f4f8}aside{box-sizing:border-box;padding:12px 16px;font-size:12px;line-height:1.5;color:#334155;background:#e2e8f0;border-bottom:1px solid #cbd5e1}iframe{display:block;width:100%;height:calc(100% - 61px);border:0}</style><aside>Commander MCP App · source preview<br>Synthetic data · isolated local host fixture</aside>'
      );
      await page.evaluate(
        ({ html, snapshot, view, theme }) => {
          window.previewCalls = [];
          window.previewSizes = [];
          window.teardownAcknowledged = false;
          const frame = document.createElement('iframe');
          frame.title = 'Commander ' + view;
          frame.name = 'commander-source-preview';
          const post = (message) =>
            frame.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*');
          window.addEventListener('message', (event) => {
            if (event.source !== frame.contentWindow) return;
            const message = event.data;
            if (message?.method === 'ui/initialize') {
              post({
                id: message.id,
                result: {
                  protocolVersion: '2026-01-26',
                  hostInfo: { name: 'commander-local-preview', version: '1.0.0' },
                  hostCapabilities: { serverTools: {} },
                  hostContext: {
                    theme,
                    safeAreaInsets: { top: 8, right: 12, bottom: 8, left: 12 },
                  },
                },
              });
            } else if (message?.method === 'ui/notifications/initialized') {
              post({
                method: 'ui/notifications/tool-result',
                params: { structuredContent: snapshot },
              });
            } else if (message?.method === 'ui/notifications/size-changed') {
              window.previewSizes.push(message.params.height);
            } else if (message?.method === 'tools/call') {
              window.previewCalls.push(message.params);
              post({ id: message.id, result: { structuredContent: snapshot } });
            } else if (message?.id === 'preview-teardown' && Object.hasOwn(message, 'result')) {
              window.teardownAcknowledged = true;
            }
          });
          frame.srcdoc = html;
          document.body.append(frame);
        },
        { html, snapshot, view, theme }
      );
      const handle = await page.waitForSelector('iframe');
      const frame = await handle.contentFrame();
      await frame.waitForFunction(() => {
        const button = document.getElementById('refresh');
        return button && !button.disabled;
      });
      await frame.locator('#refresh').click();
      await page.waitForFunction(() => window.previewCalls.length === 1);
      await frame.waitForFunction(() => {
        const button = document.getElementById('refresh');
        return button && !button.disabled;
      });
      const calls = await page.evaluate(() => window.previewCalls);
      const expected =
        view === 'workspace'
          ? {
              name: 'machine.workspace.inspect',
              arguments: { device_id: snapshot.device_id, root: snapshot.workspace.root },
            }
          : { name: 'machine.devices', arguments: {} };
      assert.deepEqual(calls, [expected]);
      const bounds = await frame.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        safeLeft: getComputedStyle(document.documentElement)
          .getPropertyValue('--commander-safe-left')
          .trim(),
      }));
      assert.ok(bounds.scrollWidth <= bounds.width, JSON.stringify(bounds));
      assert.equal(bounds.safeLeft, '12px');
      assert.equal(await frame.locator('#refresh').isVisible(), true);
      await frame.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      const file = view + '-' + label + '.png';
      await page.screenshot({ path: path.join(destination, file), fullPage: true });
      const previousSizes = await page.evaluate(() => window.previewSizes);
      await page.evaluate(() =>
        document.querySelector('iframe').contentWindow.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/host-context-changed',
            params: { safeAreaInsets: { bottom: 42 } },
          },
          '*'
        )
      );
      await page.waitForFunction(
        (count) => window.previewSizes.length > count,
        previousSizes.length
      );
      const nextHeight = await page.evaluate(() => window.previewSizes.at(-1));
      assert.ok(
        nextHeight > previousSizes.at(-1),
        'Inset change must report the taller rendered body.'
      );
      await page.evaluate(() =>
        document.querySelector('iframe').contentWindow.postMessage(
          {
            jsonrpc: '2.0',
            id: 'preview-teardown',
            method: 'ui/resource-teardown',
            params: {},
          },
          '*'
        )
      );
      await page.waitForFunction(() => window.teardownAcknowledged);
      assert.equal(await frame.locator('#refresh').isDisabled(), true);
      assert.equal(
        await frame.locator(view === 'workspace' ? '#workspace' : '#devices-section').isHidden(),
        true
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(requests, []);
      evidence.push({
        view,
        viewport: { width, height },
        theme,
        screenshot: file,
        sourcePath,
        sourceSha256: createHash('sha256').update(html).digest('hex'),
        checks: [
          'host initialization',
          'explicit tool refresh',
          'safe-area layout and dynamic resize',
          'no horizontal overflow',
          'teardown acknowledgment and hidden snapshot',
          'no page errors',
          'no network requests',
        ],
      });
      await context.close();
    }
  }
  await writeFile(
    path.join(destination, 'render-evidence.json'),
    JSON.stringify(
      { browser: browser.version(), protocolVersion: '2026-01-26', previews: evidence },
      null,
      2
    ) + '\n'
  );
  console.log(JSON.stringify({ previews: evidence.length, evidence }, null, 2));
} finally {
  await browser.close();
}
