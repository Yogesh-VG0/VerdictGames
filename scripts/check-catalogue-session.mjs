// Exercise the actual catalogue routing decision with the local browser's
// session. Only Playwright can continue a request, on its original loopback
// URL. The production hostname is used for in-memory route matching only.
import assert from 'node:assert/strict';
import { createCatalogueWorker } from './lib/catalogue-worker.mjs';
import { catalogueRevision } from '../src/lib/catalogue-revision.mjs';

const generation = 'c'.repeat(64);
const deployment = 'vgcat-' + 'd'.repeat(32);
const env = {
  PUBLIC_GENERATION: generation,
  ACTIVE_GENERATION: generation,
  FLIGHT_GENERATION: generation,
  // Intentionally no ledger. The public path must close without visibility.
};

export async function checkCatalogueSession(context, path, user, width) {
  assert.match(path, /^\/game\/browser-fixture-[a-f0-9]{10}-a$/);
  const target = 'http://127.0.0.1:3100' + path;
  const probe = await context.newPage();
  let forwarded = 0;
  let attempts = 0;
  let failed = false;
  const errors = [];
  probe.on('pageerror', (error) => errors.push(error.name));
  try {
    await probe.setViewportSize({ width, height: 900 });
    await probe.route(target, async (route) => {
      try {
        const request = route.request();
        assert.ok(
          request.isNavigationRequest() && request.method() === 'GET' && request.url() === target,
        );
        attempts++;
        const cookie = await request.headerValue('cookie');
        assert.ok(Boolean(cookie) === Boolean(user), 'Unexpected browser session state');
        const input = Object.assign(
          new Request('https://www.verdict.games' + path, {
            headers: cookie ? { cookie } : {},
          }),
          { cf: { clientAcceptEncoding: 'gzip' } },
        );
        const worker = createCatalogueWorker(
          {
            table: { [path]: 'unavailable' },
            parts: [],
            generation,
            deployment,
            capturedAt: Date.now(),
            revision: catalogueRevision,
            security: {
              'Content-Security-Policy': "default-src 'self'",
              'X-Frame-Options': 'DENY',
              'X-Content-Type-Options': 'nosniff',
              'Strict-Transport-Security': 'max-age=300',
              'Referrer-Policy': 'no-referrer',
              'Permissions-Policy': 'camera=()',
            },
          },
          async (original) => {
            assert.ok(user && original === input && original.headers.get('cookie') === cookie);
            forwarded++;
            await route.continue();
            return new Response(null, { status: 204 });
          },
        );
        const result = await worker.fetch(input, env);
        if (!forwarded) {
          assert.equal(result.status, 503);
          assert.match(result.headers.get('cache-control'), /no-store/);
          await route.fulfill({
            status: 503,
            headers: Object.fromEntries(result.headers),
            body: 'Unavailable',
          });
        }
      } catch {
        failed = true;
        await route.abort().catch(() => {});
      }
    });
    const response = await probe.goto(target, { waitUntil: 'domcontentloaded' });
    assert.equal(failed, false);
    assert.equal(attempts, 1);
    assert.equal(forwarded, user ? 1 : 0);
    assert.equal(response.status(), user ? 200 : 503);
    if (user) {
      await probe.locator('h1').filter({ hasText: 'Ownership Adventure A' }).first().waitFor();
      const valid = await probe.evaluate(async (expected) => {
        const profile = await fetch('/api/auth/me', { cache: 'no-store' });
        return (
          profile.status === 200 &&
          profile.headers.get('cache-control')?.includes('no-store') &&
          (await profile.json()).data.id === expected
        );
      }, user.id);
      assert.ok(valid, 'Dynamic page must preserve the active account');
      assert.equal(await probe.getByText(/Local private [AB]/).count(), 0);
    }
    if (!user) {
      const signedOut = await context.request.get('http://127.0.0.1:3100/api/auth/me', {
        maxRedirects: 0,
      });
      assert.equal(signedOut.status(), 401);
      await signedOut.dispose();
    }
    assert.deepEqual(errors, []);
  } finally {
    await probe.close();
  }
}
