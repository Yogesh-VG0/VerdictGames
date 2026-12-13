/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS resolves the operator Playwright install via NODE_PATH. */
const fs = require('node:fs'),
  pw = require('playwright'),
  { DatabaseSync } = require('node:sqlite');
/* eslint-enable @typescript-eslint/no-require-imports */
const base = 'http://127.0.0.1:3100',
  file = 'output/acceptance/home.jsonl';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const games = new Map(
  db
    .prepare('select slug,detail from game')
    .all()
    .map((g) => [g.slug, JSON.parse(g.detail)]),
);
db.close();
fs.writeFileSync(file, '');
async function run(engine) {
  const b = await pw[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const log = (row) => fs.appendFileSync(file, JSON.stringify({ engine, ...row }) + '\n');
    await p.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
    p.setDefaultTimeout(7000);
    await p.goto(base, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(1100);
    const hero = p.locator('[aria-label="Featured games"]');
    const slugs = new Set();
    for (let i = 1; i <= 13; i++) {
      const slide = hero.locator('[aria-roledescription=slide][aria-label="' + i + ' of 13"]');
      await slide.waitFor();
      const slug = (await slide.locator('a[href^="/game/"]').first().getAttribute('href'))
        .split('/')[2]
        .split('?')[0];
      const game = games.get(slug);
      const unique = !slugs.has(slug);
      slugs.add(slug);
      log({
        section: 'hero',
        position: i,
        slug,
        unique,
        known: !!game,
        art: !!(game?.header_image || game?.cover_image),
        pass: unique && !!game && !!(game.header_image || game.cover_image),
      });
      await hero.getByRole('button', { name: 'Next game' }).click();
    }
    await hero.locator('[aria-roledescription=slide][aria-label="1 of 13"]').waitFor();
    log({ section: 'hero wrap', pass: true });
    const summary = p.getByText('View ranking table', { exact: true });
    await summary.click();
    const rows = () =>
      p.locator('main details tbody tr').evaluateAll((items) =>
        items.map((tr) => ({
          rank: Number(tr.cells[0].innerText),
          slug: tr.querySelector('a').pathname,
          score: Number(tr.cells[2].innerText),
          reviews: Number(tr.cells[3].innerText.replaceAll(',', '')),
        })),
      );
    const initial = await rows();
    for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
      await p.setViewportSize({ width, height: 900 });
      for (const minimum of [0, 100, 1000, 10000]) {
        await p.getByLabel('Minimum reviews', { exact: true }).selectOption(String(minimum));
        for (const sort of ['rank', 'reviews', 'score']) {
          await p.getByLabel('Sort this collection').selectOption(sort);
          const expected = initial
            .filter((row) => row.reviews >= minimum)
            .sort((a, b) => (sort === 'rank' ? a.rank - b.rank : b[sort] - a[sort] || a.rank - b.rank));
          const actual = await rows();
          const overflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
          const pass = initial.length > 0 && !overflow && JSON.stringify(actual) === JSON.stringify(expected);
          log({
            section: 'collection table',
            width,
            sort,
            minimum,
            expected: expected.map((x) => x.rank),
            actual: actual.map((x) => x.rank),
            overflow,
            pass,
          });
          if (!pass) process.exitCode = 1;
        }
      }
    }
    await p.getByLabel('Minimum reviews', { exact: true }).selectOption('0');
    await summary.click();
    for (const label of ['initial', 'Deals', 'Free to Play', 'New Releases']) {
      if (label !== 'initial') {
        await p.getByRole('button', { name: label, exact: true }).first().click();
        await p.waitForTimeout(1000);
      }
      const sections = await p.evaluate(() =>
        [...document.querySelectorAll('main section')]
          .filter((s) => s.querySelector('h2'))
          .map((s) => ({
            section: s.querySelector('h2').innerText,
            slugs: [...s.querySelectorAll('a[href^="/game/"]')].map((a) => a.pathname.split('/')[2]),
            destinations: [...s.querySelectorAll('a[href^="/"]:not([href^="/game/"])')].map(
              (a) => a.pathname + a.search,
            ),
          })),
      );
      for (const s of sections) {
        const ids = [...new Set(s.slugs)];
        log({
          ...s,
          label,
          unique: ids.length,
          unknown: ids.filter((id) => !games.has(id)),
          missingArt: ids.filter((id) => games.has(id) && !games.get(id).cover_image),
          pass: null,
        });
      }
    }
  } catch (e) {
    logFailure(engine, e);
    process.exitCode = 1;
  } finally {
    await b.close();
  }
}
function logFailure(engine, e) {
  fs.appendFileSync(
    file,
    JSON.stringify({ engine, section: 'error', pass: false, error: e.message.slice(0, 300) }) + '\n',
  );
}
Promise.all(['chromium', 'webkit', 'firefox'].map(run));
