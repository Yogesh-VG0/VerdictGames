// Run after a local Next build with PLAYWRIGHT_MODULE_PATH pointing to Playwright's index.mjs.
// Serve only the built Reviews page and its static assets. No database or external network.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { webkit, chromium, firefox } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const build = resolve(process.env.NEXT_BUILD_PATH || '.next');
const origin = 'https://reviews.invalid';
const games = [
  { id: 'a', title: 'Island', slug: 'island', releaseDate: '2002-02-02' },
  { id: 'b', title: 'Island Deluxe Edition', slug: 'island-deluxe', releaseDate: '2012-04-03' },
];

async function exercise(browser, method) {
  const touch = method === 'tap';
  const page = await browser.newPage({
    viewport: { width: touch ? 320 : 1024, height: 820 }, hasTouch: touch, serviceWorkers: 'block',
  });
  const requests = [];
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (path === '/reviews') return route.fulfill({ path: join(build, 'server/app/reviews.html') });
      if (path.startsWith('/_next/static/')) return route.fulfill({ path: join(build, path.slice(7)) });
      if (path.endsWith('/steam-reviews')) {
        requests.push(path);
        return route.fulfill({ json: { success: true, data: { reviews: [], total: 0 } } });
      }
      if (path.startsWith('/api/') && url.search.includes('island')) {
        return route.fulfill({ json: { success: true, data: { items: games, total: 2, page: 1 } } });
      }
      return route.fulfill({ status: 503, json: { success: false } });
    });
    await page.goto(origin + '/reviews?source=steam');
    const input = page.getByRole('textbox', { name: 'Search games for Steam reviews' });
    const matches = page.getByRole('group', { name: 'Matching catalogue games' });
    const choice = matches.getByRole('button', { name: /Island Deluxe Edition/ });
    await input.fill('island');
    await choice.waitFor();
    if (method === 'keyboard') {
      await choice.focus();
      await choice.press('Escape');
      await matches.waitFor({ state: 'hidden' });
      await input.press('Enter');
      await choice.waitFor();
      await choice.focus();
      await choice.press('Enter');
    } else {
      // Click the nested title, reproducing WebKit's input → main blur before click.
      await choice.getByText('Island Deluxe Edition', { exact: true })[method]();
    }
    const empty = page.getByText('No Steam reviews found for this game yet.', { exact: true });
    await empty.waitFor();
    assert.deepEqual(requests, ['/api/games/island-deluxe/steam-reviews']);
    assert.equal(await input.inputValue(), 'Island Deluxe Edition');
    await matches.waitFor({ state: 'hidden' });
    await input.fill('island');
    await empty.waitFor({ state: 'hidden' });
    await choice.waitFor();
    await page.getByRole('heading', { name: 'Reviews', exact: true }).click();
    await matches.waitFor({ state: 'hidden' });
    assert.equal(requests.length, 1);
  } finally {
    await page.close();
  }
}

for (const engine of [webkit, chromium, firefox]) {
  const browser = await engine.launch(engine === chromium && process.env.CHROME_CHANNEL
    ? { channel: process.env.CHROME_CHANNEL } : {});
  try {
    for (const method of ['click', 'tap', 'keyboard']) {
      await exercise(browser, method);
      console.log(engine.name(), method, 'passed');
    }
  } finally {
    await browser.close();
  }
}
