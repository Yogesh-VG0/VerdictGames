import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [origin, output, pathname = '/'] = process.argv.slice(2);
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
if (!origin || !output || !modulePath || !/^(?:https:\/\/www\.verdict\.games|http:\/\/127\.0\.0\.1:\d+)$/.test(origin) ||
    pathname !== '/' && !(origin.startsWith('http://127.0.0.1:') && /^\/[a-z0-9-]+$/.test(pathname))) {
  throw new Error('Provide the production or loopback origin, an output directory, and PLAYWRIGHT_MODULE_PATH.');
}
const engine = process.env.PLAYWRIGHT_BROWSER ?? 'chrome';
if (!['chrome', 'chromium', 'firefox', 'webkit'].includes(engine)) throw new Error('Unsupported browser engine');
const playwright = await import(pathToFileURL(modulePath).href);
const browser = await playwright[engine === 'chrome' ? 'chromium' : engine].launch({
  headless: true, ...(engine === 'chrome' && { channel: 'chrome' }),
});
const observations = [];
await mkdir(output, { recursive: true });
try {
  for (const width of [1440, 768, 390]) {
    for (const theme of ['dark', 'light']) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 960 },
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const response = await page.goto(origin + pathname, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        const hero = page.getByRole('region', { name: 'Featured games', exact: true });
        const prefix = `${width}-${theme}`;
        await hero.waitFor({ timeout: 12_000 });
        await page.waitForLoadState('load', { timeout: 12_000 }).catch(() => {});
        const controls = hero.getByRole('button', { name: /^Go to slide / });
        const count = await controls.count() || 1;
        for (let index = 0; index < count; index++) {
          if (count > 1) {
            const control = controls.nth(index);
            if (await control.getAttribute('aria-current') !== 'true') {
              await control.click();
              if (await control.getAttribute('aria-current') !== 'true') {
                await page.waitForTimeout(300);
                if (await control.getAttribute('aria-current') !== 'true') await control.click();
              }
              await hero.locator(`button[data-slide-index="${index}"][aria-current="true"]`).waitFor({ timeout: 4000 });
            }
            await page.waitForTimeout(275);
          }
          await hero.getByRole('group', { name: /^\d+ of \d+$/ }).locator('img').first().evaluate(image =>
            Promise.race([image.decode().catch(() => {}), new Promise(resolve => setTimeout(resolve, 4000))])).catch(() => {});
          const details = await hero.evaluate(element => ({
            layout: element.getAttribute('data-hero-layout'),
            title: element.querySelector('h1')?.textContent?.trim(),
            destination: [...element.querySelectorAll('a')].find(link => link.pathname.startsWith('/game/'))?.pathname,
            stageHeight: element.querySelector('[aria-roledescription="slide"]')?.getBoundingClientRect().height,
            text: element.innerText,
            images: [...element.querySelectorAll('img')].map(image => ({
              src: image.getAttribute('src'), currentSrc: image.currentSrc, width: image.naturalWidth,
              height: image.naturalHeight, fit: getComputedStyle(image).objectFit,
              position: getComputedStyle(image).objectPosition,
            })),
            overflow: document.documentElement.scrollWidth > window.innerWidth,
          }));
          const screenshot = `${prefix}-slide-${index + 1}.jpg`;
          await hero.screenshot({ path: join(output, screenshot), type: 'jpeg', quality: 82, timeout: 10_000 });
          observations.push({ engine, width, theme, index: index + 1, count, status: response?.status(), screenshot, errors: [...errors], ...details });
        }
      } catch (error) {
        observations.push({ width, theme, error: error.message });
      } finally {
        await context.close();
        await writeFile(join(output, 'observations.json'), JSON.stringify(observations, null, 2));
      }
    }
  }
} finally {
  await browser.close();
}
