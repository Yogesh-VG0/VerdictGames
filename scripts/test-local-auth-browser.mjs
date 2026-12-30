// Uses an already installed Playwright runtime; no application dependency is
// added. Pass PLAYWRIGHT_MODULE_PATH to that runtime's index.mjs.
import assert from 'node:assert/strict';
import { checkCatalogueSession } from './check-catalogue-session.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

assert.equal(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname, '127.0.0.1');
assert.ok(process.env.PLAYWRIGHT_MODULE_PATH, 'An existing Playwright runtime is required');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const users = [];
const games = [];
const maintenanceIds = [];
let browser;
const run = randomUUID().replaceAll('-', '').slice(0, 10);
const output = 'docs/audits/2026-11-14/screenshots';
mkdirSync(output, { recursive: true });

try {
  for (const label of ['A', 'B']) {
    const email = `browser-${run}-${label.toLowerCase()}@example.test`;
    const password = `Local-${randomBytes(20).toString('hex')}!`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { preferred_username: `browser_${run}_${label.toLowerCase()}`, full_name: `Local Player ${label}` } });
    assert.ifError(error);
    const identity = { id: data.user.id, email, password, title: `Ownership Adventure ${label}` };
    users.push(identity);
    const profile = await admin.from('profiles').select('id').eq('auth_id', identity.id).single();
    assert.ifError(profile.error);
    identity.profileId = profile.data.id;
    if (label === 'A') assert.ifError((await admin.from('profiles').update({ role: 'admin' }).eq('id', identity.profileId)).error);
    const game = await admin.from('games').insert({ slug: `browser-fixture-${run}-${label.toLowerCase()}`, title: identity.title, developer: `Studio ${run}`,
      cover_image: '/icon.png', platforms: ['PC'], genres: ['Adventure'], release_date: '2025-01-01' }).select('id').single();
    assert.ifError(game.error);
    games.push(game.data.id);
    assert.ifError((await admin.from('user_games').insert({ user_id: identity.profileId, game_id: game.data.id,
      status: 'playing', notes: `Local private ${label}` })).error);
    const backlog = await admin.from('games').insert({
      slug: `browser-fixture-${run}-backlog-${label.toLowerCase()}`, title: `Separate Backlog ${label}`,
      cover_image: '/icon.png', platforms: ['PC'], genres: ['Adventure'], release_date: '2025-01-01',
    }).select('id').single();
    assert.ifError(backlog.error);
    games.push(backlog.data.id);
    assert.ifError((await admin.from('user_games').insert({ user_id: identity.profileId, game_id: backlog.data.id, status: 'wishlist' })).error);
  }
  const history = await admin.from('scheduler_runs').insert([
    { job_name: 're-enrich', status: 'success', started_at: new Date(Date.now() - 3600000).toISOString(), finished_at: new Date(Date.now() - 3500000).toISOString(), metadata: { local_browser_run: run } },
    { job_name: 're-enrich', status: 'deferred', started_at: new Date().toISOString(), finished_at: new Date().toISOString(), metadata: { outcome: 'deferred', local_browser_run: run } },
  ]).select('id');
  assert.ifError(history.error);
  maintenanceIds.push(...history.data.map(row => row.id));
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  // Simulate a distinct local client so separate verification suites do not
  // share the proxy's per-IP bucket. The limiter remains fully enabled.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
    extraHTTPHeaders: { 'x-forwarded-for': `127.2.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}` } });
  const cataloguePath = '/game/browser-fixture-' + run + '-a';
  // Compare the server-rendered catalogue before any client personalization.
  // Flight streams contain request-specific IDs, so compare actual HTML markup.
  const documentMarkup = async path => {
    const response = await context.request.get('http://127.0.0.1:3100' + path, { maxRedirects: 0 });
    assert.equal(response.status(), 200, 'Public catalogue fixture must render');
    assert.equal(response.headers()['set-cookie'], undefined);
    const html = await response.text();
    assert.ok(users.every(user => !html.includes(user.email) && !html.includes(user.id)));
    // Next may stream the resolved segment after </main> in a hidden div.
    // Exclude transport scripts and normalize only React's stream markers.
    const document = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/\bid="[BS]:[0-9a-f]+"/g, 'id="stream"');
    assert.ok(document.includes('Ownership Adventure A'), 'Expected public game in streamed HTML');
    return document;
  };
  const routes = [cataloguePath, '/developers/studio-' + run];
  const publicMarkup = await Promise.all(routes.map(documentMarkup));
  await checkCatalogueSession(context, cataloguePath, null, 390);
  const page = await context.newPage();
  const pageErrors = [];
  const authEvents = [];
  const consoleClasses = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/auth/v1/') || ['/api/auth/me', '/api/auth/bootstrap'].includes(url.pathname))
      authEvents.push({ path: url.pathname, status: response.status() });
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/auth/v1/') || url.pathname.startsWith('/api/auth/'))
      authEvents.push({ path: url.pathname, failure: request.failure()?.errorText });
  });
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    consoleClasses.push(/content security policy|connect-src/i.test(text) ? 'CSP' : /cors|cross-origin/i.test(text) ? 'CORS' : 'other');
  });
  let authProfileRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/auth/me') authProfileRequests++; });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:3100/library');
  let injectedProfileFailure = false;
  await page.route(url => url.pathname === '/api/auth/me', async route => {
    if (!injectedProfileFailure) {
      injectedProfileFailure = true;
      await route.fulfill({ status: 503, json: { success: false, error: 'Simulated local profile outage' } });
    } else await route.continue();
  });
  // Preserve real browser history in separate tabs across a logout and a
  // different login, without relying on the primary page to clear the DOM.
  async function checkLibraryThemes(identity, other, width) {
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(light => document.documentElement.classList.contains('light') === light,
        colorScheme === 'light');
      await page.getByText(identity.title, { exact: true }).first().waitFor();
      assert.equal(await page.getByText(other.title, { exact: true }).count(), 0);
      const layout = await page.evaluate(() => ({
        width: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth,
      }));
      assert.deepEqual(layout, { width, overflow: false }, 'Signed-in Library fits the viewport');
    }
    await page.emulateMedia({ colorScheme: null });
  }

  async function saveLibrary(title) {
    const tab = await context.newPage();
    await tab.goto('http://127.0.0.1:3100/library');
    await tab.getByRole('heading', { name: title, exact: true }).waitFor();
    await tab.goto('about:blank');
    return tab;
  }
  async function checkBack(tab, expected) {
    await tab.goBack({ waitUntil: 'domcontentloaded' });
    const first = tab.getByText(users[0].title, { exact: true });
    if (expected) await tab.getByRole('heading', { name: expected, exact: true }).waitFor();
    else await tab.getByRole('button', { name: 'Sign In to Get Started' }).waitFor();
    assert.equal(await first.count(), 0, 'Back must not restore the previous library');
    await tab.close();
  }
  let signedOutTab, switchedTab;
  for (const [index, identity] of users.entries()) {
    // Simulate immediate focus by an autofill client before the first frame.
    // Exercise focus with harmless text before supplying either fixture field.
    if (index === 0) await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const password = document.querySelector('[role="dialog"] input[type="password"]');
        if (!password) return;
        observer.disconnect();
        password.focus();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    // For the second real identity simulate a packaged page whose timing
    // header was stripped. An inert marker never loads a remote asset.
    if (index === 1) await page.evaluate(() => {
      const marker = document.createElement('script');
      marker.type = 'application/json';
      marker.src = '/vg-catalogue/_next/static/session-fixture.js';
      document.head.append(marker);
      window.__catalogueDocumentFixture = true;
    });
    await page.getByRole('button', { name: 'Sign In to Get Started' }).click();
    const dialog = page.getByRole('dialog');
    const emailInput = dialog.getByLabel('Email', { exact: true });
    const passwordInput = dialog.getByLabel('Password', { exact: true });
    await passwordInput.waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (index === 0) {
      assert.ok(await passwordInput.evaluate(el => el === document.activeElement), 'Dialog stole password focus');
      await page.keyboard.insertText('focus-probe');
      assert.equal(await passwordInput.inputValue(), 'focus-probe');
      assert.equal(await emailInput.inputValue(), '');
    } else {
      assert.ok(await emailInput.evaluate(el => el === document.activeElement), 'Login should focus email by default');
    }
    await emailInput.fill(identity.email);
    await passwordInput.fill(identity.password);
    const form = dialog.locator('form');
    assert.ok(await form.evaluate((element, expected) =>
      element.checkValidity() && element.querySelector('input[type="email"]')?.value === expected.email &&
      element.querySelector('input[type="password"]')?.value === expected.password,
      { email: identity.email, password: identity.password }), 'Login form did not retain the fixture fields');
    await form.evaluate(element => element.addEventListener('submit', () => { element.dataset.sent = 'true'; }, { once: true }));
    try {
      await Promise.all([
        page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/auth/v1/token"),
        page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/auth/v1/token'),
        dialog.locator('button[type="submit"]').click(),
      ]);
      if (index === 1) {
        await page.waitForFunction(() => !window.__catalogueDocumentFixture);
        assert.equal(new URL(page.url()).pathname, '/library');
        assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload');
        console.log('PASS catalogue asset marker forced document re-selection during account switch');
      }
      await page.locator('#desktop-profile-button').waitFor();
    }
    catch (error) {
      const alerts = (await page.getByRole('alert').allTextContents()).map(text => text
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[fixture email]')
        .replace(/eyJ[A-Za-z0-9_.-]+/g, '[redacted token]').slice(0, 300));
      console.error('Browser sign-in diagnostics:', JSON.stringify({ alerts, submitted: await form.evaluateAll(forms => forms[0]?.dataset.sent === 'true'), authEvents: authEvents.slice(-12), consoleClasses,
        cookieNames: (await context.cookies()).map(cookie => cookie.name) }));
      await page.screenshot({ path: `${output}/local-auth-failure.png` });
      throw error;
    }
    await page.getByRole('heading', { name: identity.title, exact: true }).waitFor();
    assert.equal(await page.getByText(users[1 - index].title, { exact: true }).count(), 0, 'Previous/other identity library must not render');
    if (index === 0) {
      signedOutTab = await saveLibrary(identity.title);
      switchedTab = await saveLibrary(identity.title);
    } else await checkBack(switchedTab, identity.title);
    await page.bringToFront();
    const titleFilter = page.getByRole('searchbox', { name: 'Find a game in your library' });
    assert.equal(await titleFilter.inputValue(), '');
    await titleFilter.fill('Ownership Adventure');
    assert.equal(await page.getByText(/^Separate Backlog/).count(), 0);
    await page.locator('main summary').filter({ hasText: 'Export' }).click();
    await page.getByText('Private JSON includes ratings, playtime and notes.', { exact: true }).waitFor();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export shown games' }).click();
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), 'verdict-games-library-all.json');
    const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
    assert.equal(exported.version, 1);
    assert.deepEqual(exported.games.map(game => game.title), [identity.title], 'Only the active library is exported');
    assert.equal(exported.games[0].notes, `Local private ${index === 0 ? 'A' : 'B'}`);
    assert.equal('userId' in exported.games[0] || 'id' in exported.games[0], false, 'Exclude account and library-row identifiers');
    const own = await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).data.id);
    assert.equal(own, identity.id, 'Browser cookie session must match current identity');
    for (const [position, path] of routes.entries()) {
      assert.ok(await documentMarkup(path) === publicMarkup[position], 'Same server-rendered catalogue for signed-in and guest');
    }
    await checkCatalogueSession(context, cataloguePath, identity, index ? 390 : 1366);
    await page.waitForFunction(() => [...document.querySelectorAll('.page-enter')].every(el => Number(getComputedStyle(el).opacity) > 0.99));
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    });
    await checkLibraryThemes(identity, users[1 - index], 1440);
    await page.screenshot({ path: `${output}/privacy-library-${index === 0 ? 'a' : 'b'}.png`, fullPage: true });
    if (index === 0) {
      await page.goto('http://127.0.0.1:3100/admin/scheduler');
      await page.getByText('Last success:', { exact: false }).first().waitFor();
      assert.ok(await page.getByText('deferred', { exact: true }).count() > 0, 'Deferred runs are visible in the actual dashboard');
      await page.screenshot({ path: `${output}/maintenance-deferred-local.png`, fullPage: true });
      await page.goto('http://127.0.0.1:3100/library');
      await page.getByRole('heading', { name: identity.title, exact: true }).waitFor();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    assert.deepEqual(await page.getByRole('navigation', { name: 'Bottom navigation' }).locator('span').allTextContents(), ['Home', 'Explore', 'Browse', 'Library', 'You'], 'Signed-in destinations stay stable');
    const you = page.getByRole('navigation', { name: 'Bottom navigation' }).getByRole('link', { name: 'You' });
    assert.ok((await you.getAttribute('href')).startsWith('/profile/'), 'You opens the authenticated profile');
    await checkLibraryThemes(identity, users[1 - index], 390);
    await page.screenshot({ path: `${output}/privacy-library-mobile-${index === 0 ? 'a' : 'b'}.png` });
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.waitFor();
    assert.ok(await drawer.getByRole('link', { name: 'Settings', exact: true }).isVisible(), 'Signed-in tablet retains settings');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (index === 1) {
      const profileEndpoint = url => url.pathname === '/api/auth/me';
      const outage = route => route.fulfill({ status: 503, json: { success: false, error: 'Simulated local profile outage' } });
      await page.route(profileEndpoint, outage);
      await page.reload();
      await page.getByRole('heading', { name: 'Your library is temporarily unavailable', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Sign In to Get Started' }).count(), 0, 'Active-session failure does not pretend the caller is signed out');
      assert.equal(await page.getByText(users[0].title, { exact: true }).count(), 0, 'Failed profile recovery cannot reveal the other library');
      await page.screenshot({ path: `${output}/privacy-profile-recovery-local.png` });
      await page.unroute(profileEndpoint, outage);
      await page.getByRole('button', { name: 'Try again', exact: true }).click();
      await page.getByRole('heading', { name: identity.title, exact: true }).waitFor();
    }
    await page.locator('#desktop-profile-button').click();
    await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Sign Out?' });
    const confirmLogout = confirmation.getByRole('button', { name: 'Sign Out', exact: true });
    if (index === 0) {
      const logoutEndpoint = url => url.pathname === '/auth/v1/logout';
      const rejectLogout = route => route.fulfill({ status: 429, json: { message: 'Simulated local logout rejection' } });
      await page.route(logoutEndpoint, rejectLogout);
      await confirmLogout.click();
      await confirmation.getByRole('alert').waitFor();
      assert.match(await confirmation.getByRole('alert').innerText(), /session may still be active/i);
      assert.equal(await page.getByRole('button', { name: 'Sign In to Get Started' }).count(), 0);
      assert.ok(await page.locator('#desktop-profile-button').isVisible());
      await page.unroute(logoutEndpoint, rejectLogout);
    }
    await confirmLogout.click();
    await confirmation.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Sign In to Get Started' }).waitFor();
    if (index === 0) {
      await checkBack(signedOutTab, null);
      // The additional tabs and recovery probes consume the ten-read
      // auth budget. Keep the same client and let its real window expire.
      await new Promise(resolve => setTimeout(resolve, 61_000));
    }
    assert.equal(await page.getByText(identity.title, { exact: true }).count(), 0, 'Private library must disappear on logout');
    assert.equal(await page.getByRole('button', { name: 'Export shown games' }).count(), 0);
  }
  await checkCatalogueSession(context, cataloguePath, null, 1366);
  console.log('PASS catalogue fallback with two real local browser sessions, anonymous and signed-out denial');
  assert.deepEqual(pageErrors, [], 'No browser JavaScript errors');
  assert.equal(injectedProfileFailure, true, 'Browser exercised real transient profile failure recovery');
  console.log('PASS browser login A → logout → login B → logout, same page, isolated libraries and verified cookies');
  console.log('PASS signed-out state restored and no browser JavaScript errors');
  console.log(`Measured own-profile requests during browser journey: ${authProfileRequests}`);
} finally {
  await browser?.close();
  const failures = [];
  if (maintenanceIds.length && (await admin.from('scheduler_runs').delete().in('id', maintenanceIds)).error) failures.push('maintenance');
  for (const id of games) if ((await admin.from('games').delete().eq('id', id)).error) failures.push('game');
  for (const user of users) if ((await admin.auth.admin.deleteUser(user.id)).error) failures.push('user');
  assert.deepEqual(failures, [], 'Disposable browser fixtures cleaned up');
}
