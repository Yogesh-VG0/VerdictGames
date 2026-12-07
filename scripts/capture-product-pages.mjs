import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [origin, output] = process.argv.slice(2);
if (!output || !process.env.PLAYWRIGHT_MODULE_PATH ||
    !/^(?:https:\/\/www\.verdict\.games|http:\/\/127\.0\.0\.1:\d+)$/.test(origin ?? '')) {
  throw new Error('Provide a trusted origin, output directory, and PLAYWRIGHT_MODULE_PATH.');
}

const engine = process.env.PLAYWRIGHT_BROWSER ?? 'chrome';
if (!['chrome', 'chromium', 'firefox', 'webkit'].includes(engine)) throw new Error('Unsupported browser engine');
const playwright = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await playwright[engine === 'chrome' ? 'chromium' : engine].launch({
  headless: true, ...(engine === 'chrome' && { channel: 'chrome' }),
});
await mkdir(output, { recursive: true });
const pages = [
  ['home', '/', 1440, 'dark'], ['explore', '/explore', 1440, 'dark'],
  ['explore-annual', '/explore?type=popular-in-year&year=2026', 768, 'light'],
  ['explore-genre', '/explore?type=genre&genre=role-playing-games-rpg', 390, 'dark'],
  ['newest', '/search?sort=newest', 390, 'light'], ['trending', '/trending', 768, 'dark'],
  ['search', '/search?q=Valheim', 1440, 'light'], ['calendar', '/calendar', 390, 'dark'],
  ['calendar-tablet', '/calendar', 768, 'light'], ['lists', '/lists', 768, 'light'],
  ['list-detail', '/lists/sci-fi-epics', 1440, 'dark'], ['deals', '/deals', 1440, 'light'],
  ['free-to-play', '/free-to-play', 390, 'dark'], ['news', '/news', 768, 'light'],
  ['compare', '/compare?g1=valheim&g2=enshrouded', 1440, 'dark'],
  ['reviews', '/reviews', 768, 'dark'], ['game-detail', '/game/valheim', 390, 'light'],
  ['developer', '/developers/dvoid', 1440, 'light'],
  ['library-anonymous', '/library', 390, 'dark'], ['settings-anonymous', '/settings', 768, 'light'],
  ['about', '/about', 1440, 'dark'], ['privacy', '/privacy', 390, 'light'],
  ['terms', '/terms', 768, 'dark'], ['not-found', '/product-acceptance-missing-page', 390, 'light'],
];
const results = [];
const settledRoutes = {
  compare: main => main.locator('a[href="/game/valheim"]').and(main.getByRole('link', { name: /Valheim/ })),
  deals: main => main.getByText(/^[1-9]\d* deals? found$/),
  'free-to-play': main => main.getByRole('heading', { level: 3 }).first(),
  news: main => main.getByRole('heading', { level: 3 }).first(),
  'library-anonymous': main => main.getByRole('button', { name: 'Sign In to Get Started' }),
};
try {
  for (const [name, path, width, theme] of pages) {
    const context = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 960 },
      colorScheme: theme, reducedMotion: 'reduce' });
    const observation = { engine, name, path, theme, width };
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.name));
      const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      const main = page.locator('main').first();
      await main.waitFor({ timeout: 8000 });
      if (Object.hasOwn(settledRoutes, name)) {
        const ready = settledRoutes[name](main).first();
        if (!await ready.isVisible()) {
          await page.screenshot({ path: join(output, name + '-initial.jpg'), type: 'jpeg', quality: 82 });
        }
        await ready.waitFor({ timeout: 12_000 });
        observation.settled = true;
      }
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => {
        const visible = [...document.querySelectorAll('main img')].filter(img => {
          const bounds = img.getBoundingClientRect();
          return bounds.bottom > 0 && bounds.top < innerHeight && bounds.right > 0 && bounds.left < innerWidth;
        }).slice(0, 16);
        return Promise.race([
          Promise.allSettled(visible.map(img => img.decode())),
          new Promise(resolve => setTimeout(resolve, 3500)),
        ]);
      });
      Object.assign(observation, {
        status: response?.status(),
        finalPath: new URL(page.url()).pathname + new URL(page.url()).search,
        errors,
        ...await page.evaluate(() => ({
          heading: document.querySelector('main h1')?.textContent?.trim(),
          canonical: document.querySelector('link[rel=canonical]')?.getAttribute('href'),
          overflow: document.documentElement.scrollWidth > innerWidth,
          documentMs: Math.round(performance.getEntriesByType('navigation')[0]?.responseStart ?? 0),
          visibleArt: [...document.querySelectorAll('main img')].filter(img => img.getBoundingClientRect().top < innerHeight)
            .slice(0, 12).map(img => ({ alt: img.alt, width: img.naturalWidth, height: img.naturalHeight })),
        })),
      });
      await page.screenshot({ path: join(output, name + '.jpg'), type: 'jpeg', quality: 82, timeout: 9000 });
    } catch (error) {
      observation.error = error.message;
    } finally {
      await context.close();
      results.push(observation);
      await writeFile(join(output, 'observations.json'), JSON.stringify(results, null, 2));
    }
  }
} finally {
  await browser.close();
}
