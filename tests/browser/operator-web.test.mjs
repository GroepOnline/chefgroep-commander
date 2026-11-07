import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createGateway } from '../../packages/gateway/src/server.mjs';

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
      timeout: 30000,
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
        await route.fulfill({ status: 302, headers: {
          location: callback.href,
          'set-cookie': login.headers.get('set-cookie'),
        } });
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
      async function navigate(view) {
        if (viewport.width <= 760) await page.locator('[data-menu-toggle]').click();
        await page.locator(`[data-view-link="${view}"]`).click();
        await page.locator(`[data-view="${view}"]:visible`).waitFor();
        assert.equal(await page.locator(`[data-view-link="${view}"]`).getAttribute('aria-current'), 'page');
        if (viewport.width <= 760) assert.equal(await page.locator('[data-menu-toggle]').getAttribute('aria-expanded'), 'false');
      }
      await navigate('devices');
      const devices = page.locator('[data-view="devices"]');
      assert.equal(await devices.locator('tbody tr').count(), 1);
      await devices.locator('[data-table-search]').fill('no-matching-device');
      assert.equal(await devices.locator('tbody tr').count(), 0);
      await devices.locator('[data-clear-filters]').click();
      assert.equal(await devices.locator('tbody tr').count(), 1);
      await devices.getByRole('button', { name: /Bekijk details/ }).click();
      assert.match(await page.locator('[data-detail-dialog]').innerText(), /browser-fixture/);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-detail-dialog]').isVisible(), false);
      for (const view of ['sessions', 'jobs', 'audit', 'access']) await navigate(view);
      assert.equal(await page.locator('#access').getByRole('link', { name: /Account beheren/ }).getAttribute('href'), `${issuer}/account`);
      assert.equal(await page.locator('#access').getByRole('link', { name: /Verbindingen beheren/ }).getAttribute('href'), `${issuer}/connections`);
      assert.match(await page.locator('#access').innerText(), /commander:read/);
      assert.equal(await page.locator('#access').getByRole('button', { name: /Uitloggen/ }).isVisible(), true);
      await navigate('overview');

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
      await page.route(`${origin}/app/api/session`, (route) => route.fulfill({ status: 503, body: '{}' }));
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.ok((await page.locator('[data-authenticated-identity]').allTextContents()).every((text) => text === ''));
      await page.unroute(`${origin}/app/api/session`);
      await page.goto(`${origin}/app`);
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      await secondTab.close();

      // Identity change cannot reuse the old cookie; the UI clears the prior user.
      subject = 'fixture-other-account';
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.equal(await page.locator('[data-authenticated-identity]').first().isVisible(), false);
      assert.ok((await page.locator('[data-authenticated-identity]').allTextContents()).every((text) => text === ''));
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
      await page.locator('#access').getByRole('button', { name: /Uitloggen/ }).click();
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
      assert.ok((await page.locator('[data-authenticated-identity]').allTextContents()).every((text) => text === ''));
      assert.equal(loginCount, 4);
      assert.deepEqual(pageErrors, []);
    }
  );
}
