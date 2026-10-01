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
      await page.route(`${origin}/app/login`, async (route) => {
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
        await route.fulfill({ status: 302, headers: { location: callback.href } });
      });
      await page.goto(`${origin}/app/login`);
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      assert.match(
        await page.locator('[data-authenticated-identity]').innerText(),
        /fixture-operator/
      );
      assert.doesNotMatch(await page.content(), /fixture-access-token|fixture-service-token/);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true
      );
      assert.equal(await page.locator('[data-refresh]').isVisible(), true);
      assert.equal(await page.getByRole('button', { name: 'Uitloggen' }).isVisible(), true);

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

      // Identity change cannot reuse the old cookie; the UI clears the prior user.
      subject = 'fixture-other-account';
      await page.locator('[data-refresh]').click();
      await page.locator('[data-snapshot-status][data-state="unauthorized"]').waitFor();
      assert.equal(await page.locator('[data-authenticated-identity]').isVisible(), false);
      assert.equal(await page.locator('[data-authenticated-identity]').textContent(), '');
      await page.locator('[data-login-again]').click();
      await page.locator('[data-snapshot-status][data-state="ready"]').waitFor();
      assert.match(
        await page.locator('[data-authenticated-identity]').innerText(),
        /fixture-other-account/
      );

      // Cross-origin and missing-CSRF behavior is covered by connect-web.test.mjs;
      // this submits the real same-origin form and checks the cookie is gone.
      const logoutResponse = page.waitForResponse(
        (response) => response.url() === `${origin}/app/logout`
      );
      await page.getByRole('button', { name: 'Uitloggen' }).click();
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
      assert.equal(await page.locator('[data-authenticated-identity]').isVisible(), false);
      assert.equal(loginCount, 3);
      assert.deepEqual(pageErrors, []);
    }
  );
}
