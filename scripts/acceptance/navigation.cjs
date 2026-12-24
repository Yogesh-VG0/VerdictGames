/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS resolves the operator Playwright install via NODE_PATH. */
const fs = require('fs'),
  pw = require('playwright'),
  assert = require('assert/strict');
/* eslint-enable @typescript-eslint/no-require-imports */
const base = 'http://127.0.0.1:3100',
  file = 'output/acceptance/navigation.jsonl';
fs.writeFileSync(file, '');
async function sweep(engine) {
  const b = await pw[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(6500);
    await p.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
    const check = async (page, action, f) => {
      const row = { engine, page, action, pass: false };
      try {
        row.result = await f();
        row.pass = true;
      } catch (e) {
        row.error = e.message.slice(0, 155);
      }
      row.url = p.url().slice(base.length);
      if (!row.pass) process.exitCode = 1;
      fs.appendFileSync(file, JSON.stringify(row) + '\n');
    };
    const goto = async (path) => {
      const r = await p.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await p.waitForTimeout(650);
      return r.status();
    };
    const at = (k, v) => p.waitForURL((u) => u.searchParams.get(k) === v);
    const button = (name) => p.getByRole('button', { name, exact: true }).first();
    await check('/game/[slug]', 'missing game without previews', async () =>
      assert.equal(await goto('/game/missing-acceptance-game'), 404),
    );
    await check('/', 'mobile menu opens by keyboard and dismisses', async () => {
      await p.setViewportSize({ width: 390, height: 844 });
      await goto('/');
      const menu = button('Open menu');
      await menu.focus();
      await p.keyboard.press('Enter');
      await button('Close menu').waitFor();
      await p.keyboard.press('Escape');
      await menu.waitFor();
    });
    await p.setViewportSize({ width: 1440, height: 960 });
    await goto('/search');
    for (const [text, platform] of [
      ['PlayStation 5', 'PlayStation 5'],
      ['Xbox Series X|S', 'Xbox Series X|S'],
    ]) {
      await check('/search', text + ' shortcut', async () => {
        await p
          .locator('footer')
          .getByText(text + ' in the Top 250', { exact: true })
          .click();
        await at('platform', platform);
        await p.waitForFunction(
          (s) =>
            document.querySelector('#explore-platform')?.value === s,
          platform,
        );
        const order = p.getByRole('group', { name: 'Discovery order' });
        await order.getByRole('button', { name: 'RAWG community ranking', pressed: true }).waitFor();
        await order.getByRole('button', { name: 'Verdict Top 250' }).click();
        await at('sort', 'rating');
        assert.equal(await p.inputValue('#explore-platform'), platform);
        await order.getByRole('button', { name: 'Verdict Top 250', pressed: true }).waitFor();
        await p.locator('main a[href^="/game/"]').first().waitFor();
        return p.locator('main a[href^="/game/"]').count();
      });
    }
    await check('/explore', 'year and history', async () => {
      await p.getByRole('button', { name: 'Best by Year' }).click();
      await at('type', 'popular-in-year');
      const year = p.locator('#explore-year');
      const now = new Date().getUTCFullYear();
      assert.equal(await year.inputValue(), String(now - 1));
      assert.equal(await p.inputValue('#explore-sort'), 'popular');
      const available = await year.locator('option:enabled').evaluateAll(nodes => nodes.map(node => Number(node.value)));
      assert.ok(available.every(value => value <= now));
      assert.ok(available.includes(now));
      await year.selectOption(String(now));
      await at('year', String(now));
      await at('platform', 'Xbox Series X|S');
      assert.equal(await year.inputValue(), String(now));
      await p.reload();
      await p.waitForFunction(
        (y) =>
          document.querySelectorAll('#explore-year').length === 1 &&
          document.querySelector('#explore-year').value === y,
        String(now),
      );
      await p.goBack();
      await p.waitForFunction((y) => document.querySelector('#explore-year')?.value === y, String(now - 1));
      await p.waitForLoadState('domcontentloaded');
      await p.waitForTimeout(700);
    });
    await goto('/search');
    await check('/search', 'list survives reload', async () => {
      await button('List').click();
      await p.reload();
      await p.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (e) => e.innerText === 'List' && e.getAttribute('aria-pressed') === 'true',
        ),
      );
    });
    await check('/search', 'genre and pagination persist', async () => {
      await p.selectOption('#search-genre-filter', 'Action');
      await at('genre', 'Action');
      await p.getByRole('navigation', { name: 'Pagination' }).getByRole('button', { name: 'Next page' }).click();
      await at('page', '2');
      await p.reload();
      assert.equal(await p.inputValue('#search-genre-filter'), 'Action');
      await p.goBack();
      await p.waitForURL((u) => !u.searchParams.has('page') && u.searchParams.get('genre') === 'Action');
    });
    await check('/search', 'Top Rated sort', async () => {
      await p.selectOption('#search-sort', 'top-rated');
      await at('sort', 'top-rated');
      await p.waitForFunction(() => !new URLSearchParams(location.search).has('page'));
    });
    for (const [tab, label] of [
      ['deals', 'Deals'],
      ['free', 'Free to Play'],
    ]) {
      await check('/search', label, async () => {
        await button(label).click();
        await at('tab', tab);
        await p.locator('main').getByText(label, { exact: false }).first().waitFor();
      });
    }
  } finally {
    await b.close();
  }
}
Promise.all(['chromium', 'firefox', 'webkit'].map(sweep)).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
