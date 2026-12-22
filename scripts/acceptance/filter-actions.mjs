import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const pw = createRequire(import.meta.url)('playwright');
const base = 'http://127.0.0.1:3100';
const results = [];
for (const engine of ['chromium', 'firefox', 'webkit']) {
  const browser = await pw[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    const p = await browser.newPage({ viewport: { width: 320, height: 800 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(9000);
    await p.route('**/*', (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    );
    await p.goto(base + '/search');
    const posters = p.locator('main .catalogue-poster-frame');
    await posters.first().waitFor();
    await p.evaluate(() => document.fonts.ready);
    const badges = await posters.evaluateAll(frames => frames.flatMap(frame => {
      const score = frame.querySelector('.hero-score-palette');
      const year = [...frame.querySelectorAll('span')].find(el => /^\d{4}$/.test(el.textContent.trim()));
      if (!score || !year) return [];
      const a = score.getBoundingClientRect();
      const b = year.getBoundingClientRect();
      return [a.left >= b.right || b.top >= a.bottom || a.top >= b.bottom || b.left >= a.right];
    }));
    assert.ok(badges.length > 0 && badges.every(Boolean), 'Browse score and year must not overlap');
    results.push({ engine, width: 320, badges: badges.length });
    await p.goto(base + '/search?platform=PC&genre=Action&year=2020&monetization=Paid', {
      waitUntil: 'domcontentloaded',
    });
    await p.waitForTimeout(1000);
    const group = p.getByRole('group', { name: 'Active filters' });
    const chips = group.getByRole('button');
    await group.waitFor();
    assert.equal(await chips.count(), 4);
    for (const k of ['platform', 'monetization', 'genre', 'year']) {
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await chips.first().focus();
      await p.keyboard.press('Enter');
      await p.waitForURL((u) => !u.searchParams.has(k));
      const count = await chips.count();
      const focus = await p.evaluate(
        () =>
          document.activeElement.id === 'search-games-query' ||
          document.activeElement.closest('[role="group"]')?.getAttribute('aria-label') === 'Active filters',
      );
      assert.ok(focus);
      results.push({ engine, k, count, focus });
    }
    await p.getByRole('button', { name: 'Filters and sorting' }).click();
    await p.locator('#search-sort').waitFor();
    assert.equal(await p.locator('#search-sort option[value="highest-rated"]').count(), 0);
    await p.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await p.setViewportSize({ width: 640, height: 960 });
    await p.waitForTimeout(300);
    results.push({
      engine,
      zoom: '200% text',
      overflow: await p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth)),
    });
    for (const width of [768, 1099, 1100, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.goto(base + '/search?platform=PC');
      await group.waitFor();
      assert.equal(await chips.count(), 1);
      await chips.first().focus();
      await p.keyboard.press('Enter');
      await p.waitForURL(url => !url.searchParams.has('platform'));
      await group.waitFor({ state: 'detached' });
      const focused = await p.evaluate(() => document.activeElement.id);
      const queryVisible = await p.locator('#search-games-query').isVisible();
      assert.equal(focused, queryVisible ? 'search-games-query' : 'search-sort');
      assert.ok(await p.locator('#' + focused).isVisible());
      results.push({ engine, width, focused });
    }
  } finally {
    await browser.close();
  }
}
fs.writeFileSync('output/acceptance/filter-actions.json', JSON.stringify(results, null, 2));
console.log(results);
