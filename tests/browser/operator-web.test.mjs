import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAppSurface, WORKSPACE_UI_URI } from '../../packages/gateway/src/app-surface.mjs';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { createOperatorWeb } from '../../packages/gateway/src/web-app.mjs';

// Explicit opt-in: use an installed Playwright module/browser, never download one.
const modulePath = process.env.COMMANDER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.COMMANDER_TEST_BROWSER;
const issuer = 'https://identity.example';
const resource = 'https://commander.example/mcp';

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(
    `rendered operator lifecycle ${viewport.width}px`,
    {
      skip:
        !modulePath || !executablePath
          ? 'explicit installed browser and Playwright module required'
          : false,
      timeout: 90000,
    },
    async (t) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'commander-browser-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      let subject = 'fixture-operator';
      let active = true;
      const gateway = createGateway({
        deviceId: 'browser-fixture',
        cwd: root,
        persistDir: path.join(root, 'state'),
        oauth: {
          resource,
          authorizationServer: issuer,
          plane: 'internal',
          introspectionUrl: `${issuer}/introspect`,
          serviceToken: 'fixture-service-token-at-least-24-chars',
          fetchImpl: async (url) =>
            String(url) === `${issuer}/oauth/token`
              ? Response.json({ access_token: 'fixture-access-token-never-in-browser' })
              : Response.json({
                  active,
                  sub: subject,
                  plane: 'internal',
                  scope: 'commander:read',
                  aud: resource,
                  exp: Math.floor(Date.now() / 1000) + 600,
                }),
        },
        webTokenEndpoint: `${issuer}/oauth/token`,
        webClientId: 'https://commander.example/oauth/client.json',
        webAccountUrl: `${issuer}/account`,
        webConnectionsUrl: `${issuer}/connections`,
        identityProviderLabel: 'Fixture Identity',
      });
      const { host, port } = await gateway.listen();
      t.after(() => gateway.close());
      const origin = `http://${host}:${port}`;
      const { chromium } = await import(pathToFileURL(modulePath).href);
      const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--disable-background-networking', '--disable-component-update'],
      });
      t.after(() => browser.close());
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(15000);
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await context.route('**/*', (route) =>
        route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort()
      );
      let loginCount = 0;
      await context.route(`${origin}/app/login`, async (route) => {
        // Exercise the real login/PKCE endpoint; only the identity-provider
        // interaction is replaced by an in-process authorization-code fixture.
        const login = await fetch(route.request().url(), { redirect: 'manual' });
        assert.equal(login.status, 302);
        const auth = new URL(login.headers.get('location'));
        assert.equal(auth.origin, issuer);
        assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(auth.searchParams.get('resource'), resource);
        loginCount++;
        const callback = new URL(auth.searchParams.get('redirect_uri'));
        assert.equal(callback.origin, origin);
        callback.searchParams.set('state', auth.searchParams.get('state'));
        callback.searchParams.set('code', 'fixture-code');
        callback.searchParams.set('iss', issuer);
        await route.fulfill({
          status: 302,
          headers: {
            location: callback.href,
            'set-cookie': login.headers.get('set-cookie'),
          },
        });
      });
      await page.goto(`${origin}/app/login`);
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      assert.match(
        await page.locator('[data-authenticated-identity]').first().textContent(),
        /fixture-operator/
      );
      assert.doesNotMatch(await page.content(), /fixture-access-token|fixture-service-token/);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true
      );
      assert.equal(await page.locator('[data-refresh]').isVisible(), true);
      // A direct fragment URL and a reload perform native anchor scrolling
      // after module startup; the shared heading and refresh must stay visible.
      await page.goto(`${origin}/connect`);
      for (const step of ['direct link', 'reload']) {
        if (step === 'direct link') await page.goto(`${origin}/app#access`);
        else await page.reload();
        await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        );
        for (const selector of ['[data-view-heading]', '[data-refresh]']) {
          assert.equal(
            await page.locator(selector).evaluate((node) => {
              const rect = node.getBoundingClientRect();
              return rect.top >= 0 && rect.bottom <= window.innerHeight;
            }),
            true,
            `${step} must retain ${selector} in the viewport`
          );
        }
        assert.equal(await page.locator('[data-view="access"]').isVisible(), true);
      }
      await page.goto(`${origin}/app#overview`);
      async function navigate(view) {
        if (viewport.width <= 760) await page.locator('[data-menu-toggle]').click();
        await page.locator(`[data-view-link="${view}"]`).click();
        await page.locator(`[data-view="${view}"]:visible`).waitFor();
        assert.equal(
          await page.locator(`[data-view-link="${view}"]`).getAttribute('aria-current'),
          'page'
        );
        if (viewport.width <= 760)
          assert.equal(
            await page.locator('[data-menu-toggle]').getAttribute('aria-expanded'),
            'false'
          );
      }
      await navigate('devices');
      const devices = page.locator('[data-view="devices"]');
      assert.equal(await devices.locator('tbody tr').count(), 1);
      await devices.locator('[data-table-search]').fill('no-matching-device');
      assert.equal(await devices.locator('tbody tr').count(), 0);
      await devices.locator('[data-clear-filters]').click();
      assert.equal(await devices.locator('tbody tr').count(), 1);
      await devices.getByRole('button', { name: /^Bekijken browser-fixture$/ }).click();
      assert.match(await page.locator('[data-detail-dialog]').innerText(), /browser-fixture/);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-detail-dialog]').isVisible(), false);
      for (const view of ['sessions', 'jobs', 'audit', 'access']) await navigate(view);
      assert.equal(
        await page
          .locator('#access')
          .getByRole('link', { name: /Account beheren/ })
          .getAttribute('href'),
        `${issuer}/account`
      );
      assert.equal(
        await page
          .locator('#access')
          .getByRole('link', { name: /Verbindingen beheren/ })
          .getAttribute('href'),
        `${issuer}/connections`
      );
      assert.match(await page.locator('#access').innerText(), /commander:read/);
      assert.equal(
        await page
          .locator('#access')
          .getByRole('button', { name: /Uitloggen/ })
          .isVisible(),
        true
      );
      await navigate('overview');

      // A temporary native disabled state drops keyboard focus. Keep the
      // refresh control focused and ignore repeated UI activation while busy.
      const refreshStarted = Promise.withResolvers();
      const releaseRefresh = Promise.withResolvers();
      let refreshReads = 0;
      await page.route(`${origin}/app/api/snapshot`, async (route) => {
        refreshReads++;
        refreshStarted.resolve();
        await releaseRefresh.promise;
        await route.continue();
      });
      await page.locator('[data-refresh]').focus();
      await page.keyboard.press('Enter');
      await refreshStarted.promise;
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-refresh]').getAttribute('aria-busy'), 'true');
      assert.equal(await page.locator('[data-refresh]').getAttribute('aria-disabled'), 'true');
      assert.equal(await page.locator('[data-refresh]').innerText(), 'Vernieuwen…');
      releaseRefresh.resolve();
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      assert.equal(
        await page
          .locator('[data-refresh]')
          .evaluate((button) => document.activeElement === button),
        true
      );
      assert.equal(await page.locator('[data-refresh]').getAttribute('aria-disabled'), 'false');
      assert.equal(await page.locator('[data-refresh]').innerText(), 'Vernieuwen');
      assert.equal(refreshReads, 1);
      await page.unroute(`${origin}/app/api/snapshot`);

      // Real DOM event, fetch and rendering: a failed refresh retains stale data.
      await page.route(`${origin}/app/api/snapshot`, (route) =>
        route.fulfill({ status: 503, body: '{}' })
      );
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="error"]').waitFor();
      assert.match(await page.locator('[data-snapshot-status]').innerText(), /niet actueel/);
      await page.unroute(`${origin}/app/api/snapshot`);
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();

      // A second tab replaces the shared cookie. Even an unavailable account
      // endpoint must not let the old page display the new session's snapshot.
      const secondTab = await context.newPage();
      await secondTab.goto(`${origin}/app/login`);
      await secondTab.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      await page.route(`${origin}/app/api/session`, (route) =>
        route.fulfill({ status: 503, body: '{}' })
      );
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.ok(
        (await page.locator('[data-authenticated-identity]').allTextContents()).every(
          (text) => text === ''
        )
      );
      await page.unroute(`${origin}/app/api/session`);
      await page.goto(`${origin}/app`);
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      await secondTab.close();

      // Identity change cannot reuse the old cookie; the UI clears the prior user.
      subject = 'fixture-other-account';
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.equal(await page.locator('[data-authenticated-identity]').first().isVisible(), false);
      assert.ok(
        (await page.locator('[data-authenticated-identity]').allTextContents()).every(
          (text) => text === ''
        )
      );
      await page.locator('[data-login-again]').click();
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      assert.match(
        await page.locator('[data-authenticated-identity]').first().textContent(),
        /fixture-other-account/
      );

      // Cross-origin and missing-CSRF behavior is covered by connect-web.test.mjs;
      // this submits the real same-origin form and checks the cookie is gone.
      await navigate('access');
      const logoutResponse = page.waitForResponse(
        (response) => response.url() === `${origin}/app/logout`
      );
      await page
        .locator('#access')
        .getByRole('button', { name: /Uitloggen/ })
        .click();
      const logout = await logoutResponse;
      assert.equal(logout.request().headers().origin, origin);
      assert.equal(
        logout.status(),
        302,
        `logout status; origin=${logout.request().headers().origin}; url=${page.url()}`
      );
      await page.waitForURL(`${origin}/`);
      assert.equal(
        (await context.cookies()).some((cookie) => cookie.name === 'commander-web'),
        false
      );
      await page.goto(`${origin}/app/login`);
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      active = false;
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.equal(await page.locator('[data-login-again]').isVisible(), true);
      assert.equal(await page.locator('[data-authenticated-identity]').first().isVisible(), false);
      assert.ok(
        (await page.locator('[data-authenticated-identity]').allTextContents()).every(
          (text) => text === ''
        )
      );
      assert.equal(loginCount, 4);
      assert.deepEqual(pageErrors, []);
    }
  );
}

test(
  'fresh operator HTML bypasses cached legacy assets as one module graph',
  {
    skip:
      !modulePath || !executablePath
        ? 'explicit installed browser and Playwright module required'
        : false,
    timeout: 90000,
  },
  async (t) => {
    const { chromium } = await import(pathToFileURL(modulePath).href);
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--disable-background-networking', '--disable-component-update'],
    });
    t.after(() => browser.close());
    // Old module contracts intentionally lack the new named exports. Partial
    // cache cases keep the entry fresh so a self-consistent old bundle cannot
    // conceal the deployment failure.
    const legacy = new Map([
      [
        '/ui/components.mjs',
        'export function DataPanel() {}\nexport function mountCopyActions() {}\nexport function mountTheme() {}',
      ],
      [
        '/ui/snapshot.mjs',
        'export const SECTIONS = [];\nexport function createSnapshotController() {}',
      ],
      [
        '/ui/connect.js',
        "import './components.mjs'; import './snapshot.mjs'; window.legacyCommanderEntry = true;",
      ],
      ['/ui/connect.css', ':root { --commander-cache-generation: legacy; }'],
    ]);
    for (const cachedPaths of [['/ui/components.mjs'], ['/ui/snapshot.mjs'], [...legacy.keys()]]) {
      await t.test(`cached ${cachedPaths.join(', ')}`, async (t) => {
        const web = createOperatorWeb();
        const hits = new Map();
        const failures = [];
        let priming = true;
        const server = http.createServer(async (req, res) => {
          try {
            const url = new URL(req.url, `http://${req.headers.host}`);
            hits.set(url.pathname, (hits.get(url.pathname) || 0) + 1);
            if (url.pathname === '/prime') {
              res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
              res.end(
                `<!doctype html><title>Cache fixture</title>${cachedPaths.includes('/ui/connect.css') ? '<link rel="stylesheet" href="/ui/connect.css">' : ''}<script type="module" src="/prime.mjs"></script>`
              );
            } else if (url.pathname === '/prime.mjs') {
              res.writeHead(200, {
                'Content-Type': 'text/javascript',
                'Cache-Control': 'no-store',
              });
              res.end(
                cachedPaths
                  .filter((route) => !route.endsWith('.css'))
                  .map((route) => `import '${route}';`)
                  .join('\n') + '\ndocument.documentElement.dataset.primed = "true";'
              );
            } else if (priming && cachedPaths.includes(url.pathname)) {
              res.writeHead(200, {
                'Content-Type': url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
                'Cache-Control': 'public, max-age=300',
              });
              res.end(legacy.get(url.pathname));
            } else if (!(await web.handle(req, res, url, { host: '127.0.0.1' }))) {
              res.writeHead(404, { 'Cache-Control': 'no-store' });
              res.end();
            }
          } catch (error) {
            failures.push(error);
            res.writeHead(500);
            res.end();
          }
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        t.after(() => new Promise((resolve) => server.close(resolve)));
        const origin = `http://127.0.0.1:${server.address().port}`;
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        t.after(() => context.close());
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        page.setDefaultNavigationTimeout(15000);
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        // Do not use page.route/context.route: Playwright disables HTTP caching
        // when interception is enabled. Verify real reuse before the rollout.
        for (const visit of ['first', 'cached']) {
          await page.goto(`${origin}/prime?visit=${visit}`);
          await page.locator('html[data-primed="true"]').waitFor();
          for (const route of cachedPaths)
            assert.equal(hits.get(route), 1, `HTTP cache did not retain ${route}`);
        }
        priming = false;
        const moduleError = page
          .waitForEvent('pageerror')
          .then((error) => ({ error: error.message }));
        await page.goto(`${origin}/connect`);
        const initialized = page
          .locator('body[data-enhanced="true"]')
          .waitFor()
          .then(() => ({ ready: true }));
        const outcome = await Promise.race([initialized, moduleError]);
        assert.equal(outcome.error, undefined, `mixed cached modules: ${outcome.error}`);
        assert.equal(outcome.ready, true);
        const prefix = new URL(
          await page.locator('script[type="module"][src]').getAttribute('src'),
          origin
        ).pathname.replace(/\/connect\.js$/, '');
        assert.match(prefix, /^\/ui\/[a-f0-9]{64}$/);
        assert.equal(
          await page.locator('link[rel="stylesheet"]').getAttribute('href'),
          `${prefix}/connect.css`
        );
        for (const name of ['connect.js', 'connect.css', 'components.mjs', 'snapshot.mjs']) {
          assert.equal(
            hits.get(`${prefix}/${name}`),
            1,
            `${name} must load from the same namespace`
          );
        }
        for (const route of cachedPaths) assert.equal(hits.get(route), 1);
        assert.equal(await page.evaluate(() => window.legacyCommanderEntry), undefined);
        assert.notEqual(
          await page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue('--commander-cache-generation')
              .trim()
          ),
          'legacy'
        );
        await page.locator('[data-menu-toggle]').click();
        assert.equal(
          await page.locator('[data-menu-toggle]').getAttribute('aria-expanded'),
          'true'
        );
        assert.deepEqual(errors, []);
        assert.deepEqual(failures, []);
      });
    }
  }
);

test(
  'workspace widget reflows definition lists without overlap at 320px',
  {
    skip:
      !modulePath || !executablePath
        ? 'explicit installed browser and Playwright module required'
        : false,
    timeout: 90000,
  },
  async (t) => {
    const html = createAppSurface({ bearerToken: 'test' }).read(WORKSPACE_UI_URI).contents[0].text;
    const { chromium } = await import(pathToFileURL(modulePath).href);
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--disable-background-networking', '--disable-component-update'],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setContent(html);
    await page.evaluate(() => {
      window.postMessage(
        {
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-result',
          params: {
            structuredContent: {
              device_id: 'dev-linux-01',
              workspace: {
                root: '/home/operator/workspaces/chefgroep-commander',
                workspace_id: 'ws_0123456789abcdef0123456789abcdef',
                head_sha: '2e9040cdd506a37be1a7ea8f047cd38eddf130fa',
                dirty: true,
                fingerprint: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              },
            },
          },
        },
        '*'
      );
    });
    await page.locator('#workspace:not([hidden])').waitFor();
    await page.locator('details summary').click();
    await page.locator('details[open]').waitFor();
    const layout = await page.evaluate(() => {
      const pairs = [];
      for (const dt of document.querySelectorAll('dt')) {
        const dd = dt.nextElementSibling;
        const range = document.createRange();
        range.selectNodeContents(dt);
        const dtRect = range.getBoundingClientRect();
        const ddRect = dd.getBoundingClientRect();
        const overlaps = !(
          dtRect.right <= ddRect.left ||
          dtRect.left >= ddRect.right ||
          dtRect.bottom <= ddRect.top ||
          dtRect.top >= ddRect.bottom
        );
        pairs.push({
          label: dt.textContent,
          dtWidth: dtRect.width,
          ddWidth: ddRect.width,
          overlaps,
        });
      }
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        pairs,
      };
    });
    assert.ok(
      layout.scrollWidth <= layout.innerWidth,
      `expected no horizontal overflow (${layout.scrollWidth} <= ${layout.innerWidth})`
    );
    assert.equal(layout.pairs.length, 6);
    for (const pair of layout.pairs) {
      assert.ok(pair.dtWidth > 0 && pair.ddWidth > 0, `expected visible geometry for ${pair.label}`);
      assert.equal(pair.overlaps, false, `expected no overlap between ${pair.label} and its value`);
    }
    assert.deepEqual(pageErrors, []);
  }
);
