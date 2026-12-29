import assert from 'node:assert/strict';

export async function checkNewsLayout(browser, base, output) {
  assert.equal(base, 'http://127.0.0.1:3100');
  const titles = [
    'Portal and the lost puzzles',
    'Journey through Hollow Knight',
    'Celeste accessibility guide',
    'How to build farms in Stardew Valley',
    'Hades combat explained',
    'Horizon wildlife design',
    'Factorio production chains',
    'Diablo seasonal adventures',
    'Forza track design',
    'Exploring Elden Ring',
    'Super Mario stars',
    'The soundtrack of Tetris',
    'Flight Simulator weather',
    'The art of Ori',
    'Terraria building community',
  ];
  const data = titles.map((title, i) => ({
    id: i + 1,
    title,
    url: 'https://publisher.test/article-' + i,
    publisherName: i % 2 ? 'Studio Weekly' : 'Game Review',
    image: '',
    publisherFavicon: '',
  }));
  for (const width of [390, 1440])
    for (const colorScheme of ['light', 'dark']) {
      const p = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 960 },
        colorScheme,
        reducedMotion: 'reduce',
      });
      let release;
      const ready = new Promise((resolve) => {
        release = resolve;
      });
      await p.route('**/*', async (r) => {
        const u = new URL(r.request().url());
        if (u.origin !== base) return r.abort();
        if (!u.pathname.startsWith('/api/gx/news/')) return r.continue();
        await ready;
        return r.fulfill({
          status: 200,
          json: { success: true, data },
          headers: { 'x-verdict-news-fetched-at': new Date().toISOString() },
        });
      });
      p.setDefaultTimeout(8000);
      await p.goto(base + '/news', { waitUntil: 'domcontentloaded' });
      await p.getByText('Loading news…', { exact: true }).waitFor();
      const before = await p.locator('main .aspect-video').first().boundingBox();
      release();
      await p.locator('main article').first().waitFor();
      const after = await p.locator('main .aspect-video').first().boundingBox();
      assert.ok(before && after && Math.abs(before.width - after.width) < 1);
      assert.equal(
        await p.evaluate(() => document.documentElement.classList.contains('light')),
        colorScheme === 'light',
      );
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const n = await p.locator('main article').count();
      assert.equal(n, 13);
      await p.screenshot({ path: output + '/news-' + width + '-' + colorScheme + '.png' });
      const picker = p.getByRole('combobox', { name: 'News source' });
      await picker.selectOption({ index: 1 });
      await p.waitForURL(/source=/);
      assert.ok((await p.locator('main article').count()) < n);
      await p.goBack();
      await p.waitForFunction(() => document.querySelectorAll('main article').length === 13);
      assert.ok(Math.abs(after.y - before.y) <= 5);
      await p.close();
    }
}
