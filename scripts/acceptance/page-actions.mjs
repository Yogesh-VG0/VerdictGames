import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const pw = createRequire(import.meta.url)('playwright');
const base = 'http://127.0.0.1:3100';
const file = 'output/acceptance/page-actions.jsonl';
fs.mkdirSync('output/acceptance', { recursive: true });
fs.writeFileSync(file, '');
await Promise.all(
  ['chromium', 'firefox', 'webkit'].map(async (engine) => {
    const browser = await pw[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
    try {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      p.setDefaultTimeout(5000);
      await p.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
      const main = p.locator('main');
      const button = (name) => main.getByRole('button', { name, exact: true });
      let path;
      const check = async (action, f) => {
        const row = { engine, path, action, pass: false };
        try {
          await f();
          row.pass = true;
        } catch (e) {
          row.error = e.message.slice(0, 180);
          process.exitCode = 1;
        }
        row.url = p.url().slice(base.length);
        fs.appendFileSync(file, JSON.stringify(row) + '\n');
      };
      const go = async (url) => {
        path = url;
        await p.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await p.waitForTimeout(850);
      };
      async function press(el, attribute = 'aria-pressed') {
        await el.focus();
        await el.press('Enter');
        await p.waitForFunction(
          ([e, k]) => e.getAttribute(k) === 'true',
          [await el.elementHandle(), attribute],
        );
      }
      await go('/compare');
      for (const [i, title, slug] of [
        [0, 'Hades', 'hades'],
        [1, 'Hollow Knight', 'hollow-knight'],
      ])
        await check('Select exact title ' + title, async () => {
          const input = main.getByRole('combobox').nth(i);
          await input.fill(title);
          const first = main.getByRole('option').first();
          await first.getByText(title, { exact: true }).and(p.locator(':not([aria-hidden=true])')).waitFor();
          await input.press('ArrowDown');
          assert.equal(await input.getAttribute('aria-activedescendant'), await first.getAttribute('id'));
          await input.press('Enter');
          await p.waitForURL((u) => u.searchParams.get('g' + (i + 1)) === slug);
          await main
            .locator('a[href="/game/' + slug + '"]')
            .first()
            .waitFor();
        });
      await check('Compare reload preserves both identities', async () => {
        await p.reload();
        for (const slug of ['hades', 'hollow-knight'])
          await main
            .locator('a[href="/game/' + slug + '"]')
            .first()
            .waitFor();
      });
      await go('/game/hades');
      const tabs = main.getByRole('tab', { name: /View screenshot/ });
      for (const [key, index] of [
        ['Home', 0],
        ['ArrowRight', 1],
        ['End', -1],
        ['ArrowRight', 0],
        ['ArrowLeft', -1],
      ])
        await check('Gallery ' + key + ' to ' + index, async () => {
          const selected = main.locator('[role=tab][aria-selected=true][aria-label^="View screenshot"]');
          await selected.press(key);
          assert.ok(
            await tabs
              .nth(index)
              .evaluate((el) => el === document.activeElement && el.ariaSelected === 'true'),
          );
        });
      for (const name of ['Next image', 'Previous image'])
        await check(name, async () => {
          const selected = main.locator('[role=tab][aria-selected=true][aria-label^="View screenshot"]');
          const old = await selected.getAttribute('id');
          await button(name).press('Enter');
          assert.notEqual(await selected.getAttribute('id'), old);
        });
      await go('/lists');
      for (const name of ['Community', 'Editorial', 'All'])
        await check(name, async () => {
          await press(button(name));
          await main.locator('a[href^="/lists/"],p[role=status]').first().waitFor();
          if (name === 'Community' && (await main.locator('p[role=status]').count()))
            assert.match(await main.innerText(), /No public community lists yet/);
        });
      await go('/reviews');
      await check('Player Thoughts', () => press(button('Player Thoughts')));
      const radios = main.getByRole('radio');
      await radios.first().waitFor();
      for (let i = 0; i < (await radios.count()); i++) {
        const r = radios.nth(i);
        await check('Reviews ' + (await r.innerText()), async () => {
          await r.press('Space');
          assert.equal(await r.getAttribute('aria-checked'), 'true');
        });
      }
      for (const v of ['helpful', 'newest'])
        await check('Reviews sort ' + v, async () => {
          const sort = p.locator('#reviews-sort');
          await sort.selectOption(v);
          assert.equal(await sort.inputValue(), v);
        });
      for (const name of ['Steam Player Reviews', 'Player Thoughts'])
        await check(name, () => press(button(name)));
      await go('/calendar');
      await check('Calendar day keyboard disclosure', async () => {
        // Posters are the default. Day headings belong to the list.
        await main.getByRole('group', { name: 'Results layout' }).getByRole('button', { name: 'List', exact: true }).click();
        const day = main.locator('button[aria-controls^="calendar-day-"]').first();
        await day.focus();
        const id = await day.getAttribute('aria-controls');
        const panel = main.locator(`[id="${id}"]`);
        await panel.waitFor({ state: 'visible' });
        for (const [key, expanded] of [['Enter', false], ['Space', true]]) {
          await p.keyboard.press(key);
          await panel.waitFor({ state: expanded ? 'visible' : 'hidden' });
          assert.equal(await panel.count(), 1, 'The controlled region must remain in the DOM');
          assert.equal(await day.getAttribute('aria-controls'), id);
          assert.equal(await day.getAttribute('aria-expanded'), String(expanded));
          assert.ok(await day.evaluate(el => el === document.activeElement));
        }
      });
      await check('Calendar platform keyboard visibility', async () => {
        const viewport = p.viewportSize();
        const options = main.getByRole('group', { name: 'Filter calendar by platform' }).getByRole('button');
        try {
          await p.setViewportSize({ width: 320, height: 780 });
          const select = main.getByRole('combobox', { name: 'Platform', exact:true });
          await select.focus();
          assert.ok(await select.evaluate(el => el === document.activeElement && el.getBoundingClientRect().right <= innerWidth));
          assert.equal(await select.locator('option').count(), await main.locator('[aria-label="Filter calendar by platform"] button').count());
          await select.press('Tab');
          const filters = main.getByRole('button', {name: /^Filters/});
          assert.ok(await filters.evaluate(el => el === document.activeElement));
          await filters.press('Enter');
          await main.getByRole('combobox', { name:'Event type' }).waitFor({state:'visible'});
          await filters.press('Space');
          await p.setViewportSize({ width: 1280, height: 780 });
          assert.ok(await options.count() > 1);
          await options.first().focus();
          for (const option of (await options.all()).slice(1)) {
            await p.keyboard.press('Tab');
            assert.ok(await option.evaluate(el => el === document.activeElement && el.getBoundingClientRect().right <= innerWidth));
          }
        } finally {
          await p.setViewportSize(viewport);
        }
      });
      // Explicit month navigation pins even the current month for Back and shared links.
      const months = await main.locator('button[data-active]').all();
      assert.equal(months.length,12);
      for (const option of months) {
        const name = await option.innerText();
        await check('Month ' + name, async () => {
          await press(option);
          const [month, year] = (await option.locator('span').first().textContent()).split(' ');
          const d = new Date(month + ' 1, ' + year + ' UTC');
          assert.equal(name,month.slice(0,3)+" '"+year.slice(-2));
          const target = d.toISOString().slice(0,7);
          assert.equal(new URL(p.url()).searchParams.get('month'), target);
        });
      }
      for (const option of await main
        .getByRole('group', { name: 'Filter calendar by platform' })
        .getByRole('button')
        .all())
        await check('Calendar ' + (await option.innerText()), () => press(option));
      await go('/news');
      for (const option of await main.locator('button[aria-pressed]').all())
        await check('News ' + (await option.innerText()), () => press(option));
    } finally {
      await browser.close();
    }
  }),
);
