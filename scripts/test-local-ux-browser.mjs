// Real local renders with public game metadata and disposable fixture records.
// Supply an existing Playwright runtime; no app dependency or production write.
import assert from 'node:assert/strict';
import { checkNewsLayout } from './lib/check-news-layout.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const phase = process.argv[2] ?? 'after';
const supplemental = process.argv.includes('--supplemental');
assert.ok(['before', 'after'].includes(phase));
const base = 'http://127.0.0.1:3100';
assert.equal(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname, '127.0.0.1');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const sql = postgres(process.env.SUPABASE_DB_URL, { max: 1 });
const ids = [], lists = [];
// Page overflow alone misses text clipped inside native selects.
async function assertPhoneSelectionFits(select, label) {
  const fits = await select.evaluate((node, text) => {
    const style = getComputedStyle(node);
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const arrow = style.appearance === 'none' ? 0 : 20;
    return canvas.measureText(text).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + arrow <= node.clientWidth;
  }, label);
  assert.ok(fits, `320px controls leave enough room to read “${label}” with active filters`);
}

async function assertCollectionFilters(page) {
  const fixtures = {
    '/api/gx/deals': ['Action', 'Action RPG'],
    '/api/gx/free-to-play': ['Adventure', 'Sports'],
    '/api/gx/top-games': ['Shooter', 'Puzzle'],
  };
  const match = url => Object.hasOwn(fixtures, url.pathname);
  await page.route(match, route => {
    const data = fixtures[new URL(route.request().url()).pathname].map(genre => ({
      id: genre, title: genre + ' Example', genres: [genre], platforms: [], storeName: 'Fixture', serviceName: 'Fixture',
    }));
    return route.fulfill({ json: { success: true, data } });
  });
  const main = page.locator('main');
  const click = name => main.getByRole('button', { name, exact: true }).click();
  const visible = text => main.getByText(text, { exact: true }).first().waitFor();
  await click('Deals');
  await main.getByRole('combobox', {name:'Genre', exact:true}).selectOption('Action');
  await visible('1 listing found');
  await visible('Action Example');
  await click('Free');
  await visible('2 games found');
  await main.getByRole('combobox', {name:'Genre', exact:true}).selectOption('Sports');
  await visible('1 game found');
  await click('Subscriptions');
  await visible('2 games found');
  await main.getByRole('combobox', {name:'Genre', exact:true}).selectOption('Puzzle');
  await visible('1 game found');
  await click('Free');
  await visible('Sports Example');
  await visible('1 game found');
  await click('Deals');
  await visible('Action Example');
  await page.waitForURL(url => url.searchParams.get('tab') === 'deals');
  await page.goBack();
  await visible('Sports Example');
  await visible('1 game found');
  await page.goForward();
  await visible('Action Example');
  await visible('1 listing found');
  await page.unroute(match);
}

const stubProviderWidgets = page => page.route(url => /^\/api\/games\/[^/]+\/(news|achievements|steam-reviews|editorial|system-requirements)$/.test(url.pathname), route => {
  const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
  const data = endpoint === 'achievements' ? { title: '', achievements: [], total: 0 } : endpoint === 'news' ? { title: '', news: [] }
    : endpoint === 'steam-reviews' ? { reviews: [], total: 0 } : endpoint === 'system-requirements' ? null : [];
  return route.fulfill({ json: { success: true, data } });
});
const output = `docs/audits/2026-11-14/screenshots/${phase}`;
mkdirSync(output, { recursive: true });
let browser;
const contrast = (element, property) => {
  const style = getComputedStyle(element);
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  const color = value => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data]; };
  const luminance = values => values.slice(0, 3).map(value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const bg = color(style.backgroundColor);
  const fg = color(property === 'placeholder' ? getComputedStyle(element, '::placeholder').color : style[property]);
  const composite = fg.map((value, i) => i < 3 ? value * fg[3] / 255 + bg[i] * (1 - fg[3] / 255) : 255);
  return (Math.max(luminance(composite), luminance(bg)) + 0.05) / (Math.min(luminance(composite), luminance(bg)) + 0.05);
};
try {
  const columns = new Set((await sql`select column_name from information_schema.columns where table_schema='public' and table_name='games'`).map(row => row.column_name));
  const source = JSON.parse(readFileSync('scripts/fixtures/public-games.json', 'utf8'));
  const now = new Date();
  const games = source.map((game, index) => ({ ...Object.fromEntries(Object.entries(game).filter(([key]) => columns.has(key))),
    id: randomUUID(), slug: `ux-fixture-${game.slug}`, featured: index < 6, trending: index < 6,
    last_enriched_at: now.toISOString() }));
  // Give the reduced-motion assertions one qualified slide independently of
  // the historical fixture dates and the availability of provider feeds.
  if (phase === 'after') Object.assign(games[0], {
    release_date: new Date(now.getTime() - 30 * 86400000).toISOString().slice(0, 10), release_status: 'released',
    score: 97, verdict_score: 97, confidence: 0.92, review_count: 60000, steam_total_count: 60000,
    critic_score: 92, critic_source_count: 2, is_provisional: false, current_players: 8000,
    players_updated_at: now.toISOString(),
    steam_app_id: 1145360, header_image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1145360/library_hero.jpg',
  });
  if (phase === 'after' && !supplemental) games.push({ ...games[0], id: randomUUID(), slug: 'ux-fixture-second-hero',
    igdb_id: null, rawg_id: null, steam_app_id: 1145350, title: 'The Second Featured Game: An Adventure Across the Kingdom',
    description: 'Explore a ruined kingdom where hidden paths, distant cities and forgotten settlements offer different ways through a layered story. A longer summary helps verify the slide layout.',
    header_image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1145350/library_hero.jpg' });
  if (phase === 'after' && !supplemental) games.push({ ...games[0], id: randomUUID(), slug: 'ux-fixture-third-hero',
    igdb_id: null, rawg_id: null, steam_app_id: 427410, title: 'The Third Featured Game',
    steam_url: 'https://store.steampowered.com/app/427410',
    header_image: 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/427410/library_hero.jpg' });
  if (phase === 'after') games.push({ ...games[0], id: randomUUID(), slug: 'ux-fixture-missing-art',
    igdb_id: null, rawg_id: null, steam_app_id: null, steam_url: null, current_players: null, players_updated_at: null,
    title: 'A Very Long Adventure Title: The Complete Collector’s Edition', cover_image: '', header_image: '', screenshots: [], featured: false, trending: false });
  assert.equal((await admin.from('games').select('id').in('slug', games.map(g => g.slug))).data?.length, 0, 'Never overwrite an existing record');
  const inserted = await admin.from('games').insert(games).select('id');
  assert.ifError(inserted.error); ids.push(...inserted.data.map(g => g.id));
  const list = await admin.from('lists').insert({ slug: `ux-fixture-${randomUUID()}`, title: 'Stories worth your time',
    description: 'Narrative adventures from the editorial catalogue.', curated_by: 'Verdict Games', is_public: true }).select('id').single();
  assert.ifError(list.error); lists.push(list.data.id);
  assert.ifError((await admin.from('list_items').insert(ids.slice(0, 4).map((game_id, position) => ({ list_id: list.data.id, game_id, position })))).error);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  if (phase === 'after' && !supplemental) await checkNewsLayout(browser, base, output);
  if (phase === 'after' && !supplemental) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.route('**/*', route => {
        const type = route.request().resourceType();
        if (type === 'script') return route.abort();
        if (type === 'image') return route.fulfill({ contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="blue"/></svg>' });
        return route.continue();
      });
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
      const logos = await page.locator('a[aria-label="Verdict.games home"] img').evaluateAll(images =>
        images.map(image => new URL(image.src).pathname));
      assert.ok(logos.length && logos.every(path => path === '/logo-88.webp'));
      const logo=readFileSync(new URL('../public/logo-88.webp', import.meta.url));
      assert.equal(logo.toString('ascii',8,12),'WEBP');
      assert.ok(logo.length>0 && logo.length<=4096);
      await page.waitForFunction(() => {
        const image = document.querySelector('[aria-roledescription="carousel"] img');
        // Test the painted first frame before hydration, independent of
        // the implementation used to reveal subsequent slides.
        if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return false;
        const bounds = image.getBoundingClientRect();
        return image.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          getComputedStyle(image).opacity === '1' && bounds.width > 0 && bounds.height > 0 &&
          bounds.bottom > 0 && bounds.top < innerHeight && bounds.right > 0 && bounds.left < innerWidth;
      }, undefined, { timeout: 10000 });
    } finally {
      await page.close();
    }
  }
  // Hold every script until after the first tap. A normal Playwright
  // navigation waits long enough to miss this server-rendered interaction.
  if (phase === 'after' && !supplemental) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
    const scripts = Promise.withResolvers();
    try {
      await page.route('**/*', async route => {
        if (route.request().resourceType() === 'script') await scripts.promise;
        return route.continue();
      });
      await page.goto(base + '/about', { waitUntil: 'commit' });
      const you = page.getByRole('navigation', { name: 'Bottom navigation' }).getByRole('button', { name: 'You' });
      const notice = page.getByText('Loading your account…', { exact: true });
      await you.tap();
      await notice.waitFor();
      await page.keyboard.press('Escape');
      await notice.waitFor({ state: 'hidden' });
      await you.tap();
      await notice.waitFor();
      scripts.resolve();
      const email = page.locator('#auth-email');
      await email.waitFor();
      assert.equal(await notice.isVisible(), false, 'The pending tap becomes one sign-in dialog');
      await email.press('Escape');
      await email.waitFor({ state: 'hidden' });
      await you.tap();
      await email.waitFor();
    } finally {
      scripts.resolve();
      await page.close();
    }
  }
  const metrics = [];
  for (const theme of ['dark', 'light']) for (const [width, height] of (supplemental ? [] : [[390, 844], [768, 1024], [1440, 1000]])) {
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `127.5.${theme === 'dark' ? 1 : 2}.${width % 250}` } });
    await context.addInitScript(theme => { localStorage.setItem('vg-theme', theme); }, theme);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // This visual suite does not test upstream provider APIs. Keep them out of
    // the run rather than consuming provider quota or mistaking outages for UI.
    await stubProviderWidgets(page);
    if (width === 390 && theme === 'dark') {
      // The real catalogue marker survives hydration. Cover only the two
      // packaged documents, leaving the ordinary Compare page untouched.
      for (const path of ['/game/ux-fixture-hades', '/compare?g1=ux-fixture-hades']) {
        await page.route(url => url.href === base + path, async route => {
          if (!route.request().isNavigationRequest()) return route.fallback();
          const response = await route.fetch();
          await route.fulfill({ response, headers: {
            ...response.headers(), 'server-timing': 'verdict-pilot;desc="' + 'a'.repeat(64) + '"',
          } });
        }, { times: 1 });
      }
    }
    const reviewRequests = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/games/ux-fixture-hades/reviews' && url.searchParams.get('public') === '1')
        reviewRequests.push(request);
    });
    const steamRequests = [];
    const isSteamPanel = request => new URL(request.url()).pathname === '/api/games/ux-fixture-hades/steam-reviews';
    page.on('request', request => { if (isSteamPanel(request)) steamRequests.push(request); });
    for (const [name, route] of [['home', '/'], ['game', '/game/ux-fixture-hades'], ['browse', '/search'], ['search', '/search?q=Hades'], ['explore', '/explore'], ['calendar', '/calendar?month=2026-11'], ['reviews', '/reviews'], ['lists', '/lists'], ['compare', '/compare?g1=ux-fixture-hades'], ['library', '/library']]) {
      const start = Date.now();
      await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (name === 'browse' && phase === 'after') {
        await page.getByRole('heading', { name: 'Browse', exact: true }).first().waitFor();
        await page.locator('main a[href^="/game/"]').first().waitFor();
      }
      await page.locator('main').waitFor();
      await page.locator('h1,h2').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      const data = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth,
        title: document.querySelector('h1,h2')?.textContent, searches: [...document.querySelectorAll('input[type=search]')].filter(e => e.getBoundingClientRect().width > 0).length,
        headerRight: Math.max(...[...document.querySelectorAll('header a,header button,header input')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.getBoundingClientRect().right)),
        headingOpacity: getComputedStyle(document.querySelector('h1,h2')).opacity }));
      metrics.push({ name, theme, width, elapsedToRenderMs: Date.now() - start, ...data });
      await page.screenshot({ path: `${output}/${name}-${theme}-${width}.png` });
      if (phase === 'after') {
        assert.equal(data.overflow, false, `${name}/${theme}/${width}: horizontal overflow`);
        assert.ok(data.headerRight <= width + 1, `${name}/${theme}/${width}: header controls offscreen`);
        if (name === 'home' && width === 390) {
          assert.equal(await page.getByText('View ranking table', {exact:true}).count(), 0);
          assert.equal(await page.locator('main [aria-label="Discovery collections"],main [aria-label="Top rated by platform"]').count(), 0);
          const picks = page.locator('main section').filter({has:page.getByRole('heading',{name:'Verdict Picks'})});
          assert.ok(await picks.locator('a[href^="/game/"]').count());
          assert.ok(await picks.locator('a[href="/explore?type=all-time&sort=rating"]').count());
          const heading = page.locator('[data-slot="gradient-text"] > span').first();
          await heading.scrollIntoViewIfNeeded();
          await page.waitForTimeout(350);
          const position = await heading.evaluate(el => getComputedStyle(el).backgroundPositionX);
          await page.waitForTimeout(250);
          assert.notEqual(await heading.evaluate(el => getComputedStyle(el).backgroundPositionX), position, 'Visible headings animate');
          assert.equal(await heading.evaluate(el => el.getAnimations()[0]?.effect.getTiming().duration), 3000, 'Signal heading cycle');
          const offscreen = () => [...document.querySelectorAll('[data-slot="gradient-text"] > span:first-child')]
            .filter(el => { const r = el.getBoundingClientRect(); return r.top > innerHeight + 150 || r.bottom < -150; })
            .map(el => ({ text: el.textContent, position: getComputedStyle(el).backgroundPositionX }));
          const before = await page.evaluate(offscreen);
          assert.ok(before.length > 0, 'Homepage has offscreen headings to verify');
          await page.waitForTimeout(250);
          assert.deepEqual(await page.evaluate(offscreen), before, 'Offscreen heading gradients stay static');
        }
        if (name === 'search') assert.equal(data.searches, 1, 'Search page has one visible search context');
        if (name === 'search') {
          const field = page.getByRole('searchbox', { name: 'Search games', exact: true });
          for (const [property, minimum] of [['borderTopColor', 3], ['color', 4.5], ['placeholder', 4.5]]) {
            const ratio = await field.evaluate(contrast, property);
            metrics.push({ name: 'contrast', theme, width, property, ratio });
            assert.ok(ratio >= minimum, `${theme} search ${property}: ${ratio.toFixed(2)} contrast`);
          }
          if (width === 390) {
            const filterButton = page.getByRole('button', { name: /^Filters/ });
            await filterButton.click();
            const filterSheet = page.getByRole('dialog', { name: 'Filters' });
            await filterSheet.waitFor();
            const platform = filterSheet.getByRole('combobox', { name: 'Platform', exact: true });
            await platform.focus();
            await page.keyboard.press('ArrowDown');
            assert.equal(await platform.inputValue(), 'PC');
            await page.keyboard.press('Escape');
            await filterSheet.waitFor({ state: 'hidden' });
            assert.equal(await filterButton.evaluate(node => node === document.activeElement), true, 'Filter sheet restores focus');
            assert.equal(new URL(page.url()).searchParams.has('platform'), false, 'Dismissal discards a draft');
            await filterButton.click();
            await platform.selectOption('PC');
            await filterSheet.getByRole('button', { name: 'Apply filters' }).click();
            await page.waitForURL(url => url.searchParams.get('platform') === 'PC');
            await page.setViewportSize({ width: 320, height });
            await assertPhoneSelectionFits(page.locator('#search-sort-bar'), 'Most popular');
            // The URL changes before the PC result grid replaces its skeleton.
            const facts = page.locator('main [aria-busy="false"] .catalogue-card-facts');
            await facts.first().waitFor({ state: 'visible' });
            const narrowFacts = await facts.evaluateAll(nodes =>
              nodes.filter(node => node.clientWidth <= 136 && node.children.length > 1)
                .map(node => node.scrollWidth <= node.clientWidth + 1 &&
                  node.lastElementChild.getBoundingClientRect().top >= node.firstElementChild.getBoundingClientRect().bottom - 1));
            assert.ok(narrowFacts.length && narrowFacts.every(Boolean), 'Narrow cards keep facts below the score');

            await page.setViewportSize({ width, height });
            if (theme === 'dark') await assertCollectionFilters(page);
          }
        }
        if (name === 'compare') {
          await page.getByRole('region', { name: 'Selected comparison game' }).getByRole('heading', { name: 'Hades', exact: true }).waitFor();
          const second = page.getByRole('combobox', { name: 'Search second game...' });
          await second.fill('Baldur');
          await page.getByRole('option').first().waitFor();
          await second.press('Escape');
          await page.getByRole('option').first().waitFor({ state: 'hidden' });
          assert.equal(await second.getAttribute('aria-expanded'), 'false');
          await second.press('ArrowDown');
          await page.getByRole('option').first().waitFor();
          assert.equal(await second.inputValue(), 'Baldur');
          assert.equal(await second.getAttribute('aria-activedescendant'), await page.getByRole('option').first().getAttribute('id'));
          await second.press('Enter');
          await page.getByRole('region', { name: 'Verdict for Hades', exact: true }).waitFor();
          const compared = games.find(game => game.slug === 'ux-fixture-baldurs-gate-iii');
          await page.getByRole('region', { name: `Verdict for ${compared.title}`, exact: true }).waitFor();
          assert.ok(await page.getByText('Review confidence', { exact: true }).isVisible());
          assert.ok(await page.getByText('Reviews used in scoring', { exact: true }).isVisible());
          assert.ok(page.url().includes('g2='), 'Keyboard comparison selection persists in URL');
          const players = page.getByText('Last Steam player count', { exact: true }).locator('..');
          const observations = await players.locator('time').evaluateAll(nodes => nodes.map(node => Date.parse(node.dateTime)));
          assert.deepEqual(observations, [now.getTime(), Date.parse(compared.players_updated_at)],
            'Compare preserves each Steam observation timestamp even when one is older');
          assert.equal(await players.getByText('Players Now', { exact: true }).count(), 0);
          await page.getByRole('button', { name: 'Swap games' }).click();
          await page.waitForURL(url => url.searchParams.get('g1') === compared.slug && url.searchParams.get('g2') === 'ux-fixture-hades');
          if (width === 390 && theme === 'light') {
            await page.goBack();
            await page.waitForURL(url => url.searchParams.get('g1') === 'ux-fixture-hades' && url.searchParams.get('g2') === compared.slug);
            await page.getByRole('region', { name: 'Verdict for Hades', exact: true }).waitFor();
            await page.goForward();
            await page.waitForURL(url => url.searchParams.get('g1') === compared.slug && url.searchParams.get('g2') === 'ux-fixture-hades');
            await page.getByRole('region', { name: 'Verdict for Hades', exact: true }).waitFor();
            await page.route('**/api/compare?*', route => route.fulfill({ status: 503, body: '' }), { times: 1 });
          }
          const response = await page.reload({ waitUntil: 'domcontentloaded' });
          if (width === 390 && theme === 'light') {
            await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
          }
          const markup = await response.text();
          assert.ok(markup.includes('Compare games') && !markup.includes('ux-fixture-hades') && !markup.includes('ux-fixture-baldurs-gate-iii'),
            'Shared links return the same static shell without embedding game data');
          await page.getByText('Last Steam player count', { exact: true }).waitFor();
          await page.getByText('Reviews used in scoring', { exact: true }).waitFor();
          await page.getByRole('region', { name: 'Verdict for Hades', exact: true }).waitFor();
          assert.equal(await page.getByRole('combobox', { name: 'Search first game...' }).inputValue(), compared.title);
          await page.getByRole('button', { name: 'Remove first game' }).click();
          await page.waitForURL(url => !url.searchParams.has('g1') && url.searchParams.get('g2') === 'ux-fixture-hades');
          await page.getByRole('region', { name: 'Selected comparison game' }).waitFor();
          await page.getByRole('button', { name: 'Remove second game' }).click();
          await page.waitForURL(base + '/compare');
        }
        if (name === 'game' && theme === 'light') {
          if (width === 390) assert.equal(reviewRequests.length, 0, 'Offscreen activity and reviews stay deferred on phones');
          assert.equal(steamRequests.length, 0, 'Steam excerpts stay deferred on the first screen');
        }
        if (name === 'game' && width === 390) {
          // Phones replace the breadcrumb with the save action and genre links.
          const save = page.getByRole('button', { name: 'Add to Library', exact: true });
          const saveBox = await save.boundingBox();
          assert.ok(saveBox && saveBox.y < 480 && saveBox.height >= 44, 'Save action is on the first screen');
          const sectionTargets = await page.getByRole('navigation', { name: 'On this game page' }).locator('a').evaluateAll(links =>
            links.map(link => Boolean(document.getElementById(link.hash.slice(1)))));
          assert.ok(sectionTargets.length >= 4 && sectionTargets.every(Boolean), 'Every game navigation link has a section');
          assert.match(await page.locator('main section').first().getByRole('link', { name: 'Action', exact: true }).getAttribute('href'), /genre=Action/);
          // The heading and the Details panel each link the studio once.
          const developer = page.getByRole('link', { name: 'Supergiant Games', exact: true });
          assert.equal(await developer.count(), 2);
          assert.equal(await page.locator('#game-details').getByRole('link', { name: 'Supergiant Games', exact: true }).count(), 1);
          for (const link of await developer.all()) assert.equal(await link.getAttribute('href'), '/developers/supergiant-games');
          const trailer = page.getByRole('button', { name: 'Play Hades trailer', exact: true });
          await trailer.scrollIntoViewIfNeeded();
          await trailer.locator('img').first().waitFor();
          await page.screenshot({ path: `${output}/trailer-${theme}-390.png` });
          if (theme === 'dark') {
            const carousel = page.getByRole('region', { name: 'Hades screenshots', exact: true });
            const thumbnails = carousel.getByRole('tab');
            const last = await thumbnails.count() - 1;
            assert.ok(last > 0, 'The fixture has multiple screenshots');
            await thumbnails.first().focus();
            for (const [key, index] of [['ArrowRight', 1], ['End', last], ['ArrowRight', 0], ['ArrowLeft', last], ['Home', 0]]) {
              await page.keyboard.press(key);
              const selected = thumbnails.nth(index);
              assert.equal(await selected.evaluate(element => element === document.activeElement), true, `${key} moves thumbnail focus`);
              assert.equal(await selected.getAttribute('aria-selected'), 'true', `${key} selects the focused screenshot`);
              assert.equal(await selected.getAttribute('tabindex'), '0', 'The active screenshot is in the tab order');
              assert.equal(await carousel.getByRole('tabpanel').getAttribute('aria-labelledby'), await selected.getAttribute('id'));
            }
          }
        }
        if (name === 'game' && theme === 'light') {
          // The trailer test may already have scrolled into the preload margin.
          if (!steamRequests.length) {
            await Promise.all([
              page.waitForRequest(isSteamPanel, { timeout: 10000 }),
              page.locator('#game-reviews').evaluate(node => node.scrollIntoView({ block: 'end', behavior: 'instant' })),
            ]);
          }
          await page.locator('main [data-game-activity]').evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await page.getByText('8,000', { exact: true }).first().waitFor();
          assert.equal(reviewRequests.length, 1, 'Activity, editorial presence and community reviews share one read');
          assert.equal(steamRequests.length, 1, 'Approaching player reviews loads Steam excerpts once');
        }
        if (name === 'game' && theme === 'dark' && width !== 768) {
          assert.equal(await page.locator('a[href*="/compare?g1="]').count(), 0);
          const select = page.getByRole('button', { name: 'Compare', exact: true });
          const target = await select.boundingBox();
          assert.ok(target && target.height >= 44 && target.x + target.width <= width);
          const transitions = [];
          const observe = request => {
            if (new URL(request.url()).pathname === '/compare') transitions.push(request.resourceType());
          };
          if (width === 390) {
            page.on('request', observe);
          }
          if (width === 390) await select.click();
          else await select.press('Enter');
          await page.waitForURL(url => url.pathname === '/compare' && url.search === '?g1=ux-fixture-hades');
          await page.getByRole('region', { name: 'Selected comparison game' })
            .getByRole('heading', { name: 'Hades', exact: true }).waitFor();
          if (width === 390) {
            assert.deepEqual(transitions, ['document'], 'A packaged game skips the incompatible Compare Flight request');
            await page.waitForFunction(() => {
              const button = document.querySelector('button[aria-label="Remove first game"]');
              return button && Object.keys(button).some(key => key.startsWith('__reactProps'));
            });
            await page.getByRole('button', { name: 'Remove first game' }).click();
            await page.waitForURL(base + '/compare');
            await page.getByText('Choose two games to compare', { exact: false }).waitFor();
            page.off('request', observe);
            assert.deepEqual(transitions, ['document', 'document'], 'Clearing the packaged selection returns to the live application');
          }
        }
        if (name === 'library') {
          const trigger = page.getByRole('button', { name: 'Sign In to Get Started' });
          assert.ok(await trigger.evaluate(contrast, 'color') >= 4.5, 'Primary action text contrast');
          await trigger.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement));
          assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)), 'Auth captures focus');
          await page.keyboard.press('Shift+Tab');
          assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)), 'Auth traps keyboard focus');
          await dialog.evaluate(node => {
            const elements = [...node.querySelectorAll('a[href],button:not([disabled]),input:not([disabled])')].filter(el => el.getClientRects().length);
            elements.at(-1)?.focus();
          });
          await page.keyboard.press('Tab');
          assert.equal(await dialog.evaluate(node => node.querySelector('button:not([disabled])') === document.activeElement), true, 'Last-to-first auth focus wrap');
          await page.keyboard.press('Shift+Tab');
          assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)), 'First-to-last auth focus wrap');
          await page.waitForFunction(() => {
            const node = document.querySelector('[role="dialog"]');
            return node && Number(getComputedStyle(node).opacity) >= 0.999 && Number(getComputedStyle(node.parentElement).opacity) >= 0.999;
          });
          await page.screenshot({ path: `${output}/auth-${theme}-${width}.png` });
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          await page.waitForFunction(() => document.activeElement?.textContent?.includes('Sign In to Get Started'));
          assert.equal(await trigger.evaluate(node => node === document.activeElement), true, 'Auth restores trigger focus');
        }
        if (name === 'explore') {
          const collections=page.getByRole('navigation',{name:width<1024?'Discover':'Primary navigation',exact:true});
          for(const label of ['Trending','New Releases','Coming Soon','Top Rated','Genres']){
            const dest=collections.getByRole('link',{name:label,exact:true});
            await dest.focus();
            const rect=await dest.boundingBox();
            assert.ok(rect && rect.width>=44 && rect.height>=44 && rect.x>=0 && rect.x+rect.width<=width+1,label+' reachable by keyboard');
          }
          assert.equal(await collections.locator('[aria-current="page"]:visible').count(),width<1024?2:1);
          if(width>=1024){
            const widthIs=test=>page.waitForFunction(({test})=>{const w=document.querySelector('.site-rail').clientWidth;return test==='open'?w>200:w<100},{test});
            await page.keyboard.press('Escape');
            await page.mouse.move(width/2,height/2);
            await widthIs('compact');
            await page.mouse.move(38,height/2);
            await widthIs('open');
            assert.equal(await page.evaluate(()=>parseFloat(getComputedStyle(document.body).paddingLeft)),76,'Opening the rail never moves the page');
            const pin=collections.getByRole('button',{name:'Keep sidebar open'});
            await pin.click();
            await page.mouse.move(width/2,height/2);
            await page.waitForFunction(()=>parseFloat(getComputedStyle(document.body).paddingLeft)>200);
            await widthIs('open');
            await pin.click();
            await page.mouse.move(width/2,height/2);
            await widthIs('compact');
          }
        }
        if (name === 'calendar') {
          assert.equal(await page.getByText(/ROG:.*campaign|ProArt Masters Talks|ASUS OLED campaign/i).count(), 0, 'Calendar excludes known non-game advertising');
          if (width === 390) {
            const period = page.getByRole('navigation', { name: 'Calendar period' });
            const boxes = await period.locator(':scope > *').evaluateAll(nodes =>
              nodes.map(el => ({ top: el.offsetTop, height: el.offsetHeight })));
            assert.ok(boxes.length >= 3 && boxes.every(box => box.top === boxes[0].top && box.height >= 44),
              'Calendar controls share one row with full touch targets');
          }
          const month = page.locator('button[data-active]').last();
          await month.focus();
          const rect = await month.boundingBox();
          assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width + 1, 'Final month is fully reachable');
          if (width === 390) {
            await page.setViewportSize({ width: 320, height });
            const filters = page.getByRole('button', { name: 'Filters', exact: true });
            assert.equal(await filters.getAttribute('aria-expanded'), 'false');
            await filters.press('Enter');
            assert.equal(await filters.getAttribute('aria-expanded'), 'true');
            const evidence = page.getByRole('combobox', { name: 'Filter by release evidence', exact: true });
            await evidence.selectOption('Unconfirmed');
            await page.getByRole('button', { name: 'Clear filters', exact: true }).waitFor();
            assert.equal(await evidence.inputValue(), 'Unconfirmed');
            await assertPhoneSelectionFits(evidence, 'Unconfirmed');
            const canonical = page.locator('link[rel="canonical"]');
            const before = await canonical.getAttribute('href');
            const noindex = page.locator('meta[name="robots"][content*="noindex"]');
            await noindex.waitFor({ state: 'attached' });
            await page.goBack();
            await noindex.waitFor({ state: 'detached' });
            await page.goForward();
            await noindex.waitFor({ state: 'attached' });
            await page.getByRole('button', { name: 'Next month', exact: true }).click();
            await page.waitForFunction(old => document.querySelector('link[rel="canonical"]')?.href !== old, before);
            const next = await canonical.getAttribute('href');
            assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), next);
            assert.equal(new URL(next).searchParams.has('status'), false);
            await page.goBack();
            await page.waitForFunction(old => document.querySelector('link[rel="canonical"]')?.href === old, before);
            await page.setViewportSize({ width, height });
          }
        }
        if (width === 768 && name === 'home') {
          const menu = page.getByRole('button', { name: 'Open menu', exact: true });
          await menu.click();
          await page.getByRole('dialog', { name: 'Menu' }).waitFor();
          await page.keyboard.press('Escape');
          assert.equal(await menu.evaluate(node => node === document.activeElement), true, 'Tablet drawer restores focus');
        }
        if (width === 390) {
          assert.deepEqual(await page.getByRole('navigation', { name: 'Bottom navigation' }).locator('span').allTextContents(), ['Home', 'Discover', 'Browse', 'Calendar', 'You']);
        }
      }
    }
    assert.deepEqual(errors, [], 'No uncaught UI errors');
    await context.close();
    console.log(`Rendered ${phase} ${theme} ${width}: ten routes`);
  }
  if (phase === 'after') {
    if (!supplemental) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference',
        extraHTTPHeaders: { 'x-forwarded-for': '127.6.3.1' } });
      try {
        await page.clock.install();
        await page.goto(base, { waitUntil: 'domcontentloaded' });
        await page.mouse.move(0, 0);
        const hero = page.getByRole('region', { name: 'Featured games' });
        const pause = hero.getByRole('button', { name: 'Pause slideshow' });
        const play = hero.getByRole('button', { name: 'Play slideshow' });
        const slide = hero.getByRole('group', { name: /^\d+ of \d+$/ });
        const position = () => slide.getAttribute('aria-label');
        await pause.waitFor();
        const initial = await position();
        const height = (await slide.boundingBox()).height;
        assert.equal(await pause.locator('rect[pathLength]').evaluate(outline => outline.getAnimations().length), 1);
        await page.clock.runFor(7200);
        assert.notEqual(await position(), initial, 'Desktop autoplay advances without interaction');
        assert.equal((await slide.boundingBox()).height, height, 'Longer hero copy preserves the artwork and controls position');
        const next = hero.getByRole('button', { name: 'Next game' });
        const previous = hero.getByRole('button', { name: 'Previous game' });
        const previousPosition = await position();
        await next.click();
        assert.notEqual(await position(), previousPosition);
        assert.equal(await play.count(), 1, 'Manual navigation pauses playback');
        await previous.click();
        assert.equal(await position(), previousPosition);
        await page.clock.runFor(7200);
        assert.equal(await position(), previousPosition, 'Autoplay waits for explicit restart after Previous');
        await next.click();
        const paused = await position();
        await page.clock.runFor(7200);
        assert.equal(await position(), paused, 'Pause stops playback');
        await play.click();
        await page.clock.runFor(7200);
        assert.notEqual(await position(), paused, 'Play resumes while its control keeps focus and hover');
        assert.equal(await pause.evaluate(button => button === document.activeElement), true);
        const art = slide.locator('img').first();
        await art.click();
        await play.waitFor();
        const pausedOnSlide = await position();
        await page.clock.runFor(7200);
        assert.equal(await position(), pausedOnSlide, 'Clicking the slide pauses autoplay');
        await art.click();
        await pause.waitFor();
        await page.clock.runFor(7200);
        assert.notEqual(await position(), pausedOnSlide, 'Clicking the slide again resumes with the pointer still over it');
        await page.keyboard.press('Tab');
        await hero.focus();
        await play.waitFor();
        await play.focus();
        await page.keyboard.press('Enter');
        await pause.waitFor();
        await page.keyboard.press('Tab');
        assert.equal(await previous.evaluate(button => button === document.activeElement), true);
        await play.waitFor();
        const keyboardPosition = await position();
        await page.clock.runFor(7200);
        assert.equal(await position(), keyboardPosition, 'Tabbing within the carousel pauses playback after keyboard Play');
      } finally {
        await page.close();
      }
      const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        extraHTTPHeaders: { 'x-forwarded-for': '127.6.3.2' } });
      try {
        const page = await mobile.newPage();
        await page.goto(base, { waitUntil: 'domcontentloaded' });
        const hero = page.getByRole('region', { name: 'Featured games' });
        const indicators = hero.getByRole('group', { name: 'Select a featured game' });
        const buttons = indicators.getByRole('button');
        const first = buttons.first();
        const second = buttons.nth(1);
        const last = buttons.last();
        await hero.getByRole('button', { name: 'Play slideshow' }).waitFor();
        await indicators.scrollIntoViewIfNeeded();
        const from = await first.boundingBox();
        const middle = await second.boundingBox();
        const to = await last.boundingBox();
        assert.ok(from && middle && to && to.x > middle.x, 'Mobile shows at least three indicators');
        const touch = await mobile.newCDPSession(page);
        const x = from.x + from.width / 2;
        const y = from.y + from.height / 2;
        const end = to.x + to.width / 2;
        const send = (type, x, y) => touch.send('Input.dispatchTouchEvent', { type,
          touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        await send('touchStart', x, y);
        await send('touchMove', middle.x + middle.width / 2, y);
        await page.waitForFunction(() => document.querySelector('[aria-label^="Go to slide 2:"]')?.hasAttribute('aria-current'));
        await send('touchMove', end, y);
        await page.waitForFunction(() => document.querySelector('[aria-label="Select a featured game"] button:last-of-type')?.hasAttribute('aria-current'));
        await send('touchEnd');
        assert.equal(await last.getAttribute('aria-current'), 'true', 'Drag follows the finger and keeps the final slide');
        assert.equal(await hero.getByRole('button', { name: 'Play slideshow' }).count(), 1, 'Scrubbing preserves manual mode on mobile');
        await first.tap();
        assert.equal(await first.getAttribute('aria-current'), 'true', 'A simple tap still selects its slide');
      } finally {
        await mobile.close();
      }
    }
    const sitemap = await fetch(base + '/sitemap.xml');
    assert.equal(sitemap.status, 200, 'Local sitemap loads with restricted profile privileges');
    const xml = await sitemap.text();
    for (const game of games.slice(0, 7)) assert.ok(xml.includes(`/game/${game.slug}</loc>`), `Eligible fixture ${game.slug} is in sitemap`);
    // The owner approved mainstream mature games; Nudity alone is not adult-only.
    assert.ok(xml.includes('/game/ux-fixture-grand-theft-auto-vi</loc>'), 'Mainstream mature fixture stays discoverable');
    assert.ok(!xml.includes('/library</loc>') && !xml.includes('/settings</loc>'), 'Private account routes stay out of sitemap');
    for (const theme of ['dark', 'light']) {
      const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `127.6.${theme === 'dark' ? 1 : 2}.1` } });
      await context.addInitScript(theme => localStorage.setItem('vg-theme', theme), theme);
      const page = await context.newPage();
      await stubProviderWidgets(page);
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.getByText('Autoplay off · reduced motion', { exact: true }).waitFor({state:'attached'});
      assert.equal(await page.getByRole('button',{name:'Pause slideshow',exact:true}).count(),0,'Reduced motion disables slideshow autoplay without a duplicate visible indicator');
      const title = await page.locator('h1').textContent();
      const heading = page.locator('[data-slot="gradient-text"] > span').first();
      await heading.scrollIntoViewIfNeeded();
      const gradientPosition = await heading.evaluate(el => getComputedStyle(el).backgroundPositionX);
      await page.waitForTimeout(6300);
      assert.equal(await heading.evaluate(el => getComputedStyle(el).backgroundPositionX), gradientPosition, 'Reduced-motion heading gradient stays static, including JS-driven motion');
      assert.equal(await page.locator('h1').textContent(), title, 'Reduced-motion hero does not auto-advance');
      const activeAnimations = await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().duration > 1).length);
      assert.equal(activeAnimations, 0, 'No running CSS/WAAPI animations in reduced-motion homepage');
      await page.goto(base + '/game/ux-fixture-missing-art', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'A Very Long Adventure Title: The Complete Collector’s Edition', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Missing artwork and long title fit');
      await page.screenshot({ path: `${output}/missing-art-${theme}-390.png` });
      await page.goto(base + '/search?q=Hades', { waitUntil: 'load' });
      // The server-rendered input can be visible before React handles changes.
      const filterToggle = page.getByRole('button', { name: /^Filters/, expanded: false });
      const platformFilters = page.getByRole('dialog', {name:'Filters'}).getByRole('combobox', { name: 'Platform', exact: true });
      for (let attempt = 0; attempt < 4 && !(await platformFilters.isVisible()); attempt++) {
        await filterToggle.click();
        await platformFilters.waitFor({ state: 'visible', timeout: 1000 }).catch(error => {
          if (error.name !== 'TimeoutError') throw error;
        });
      }
      await platformFilters.waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Close filters', exact: true }).click();
      await platformFilters.waitFor({ state: 'hidden' });

      const layout = page.getByRole('group', { name: 'Results layout' });
      const listButton = layout.getByRole('button', { name: 'List', exact: true });
      const gridButton = layout.getByRole('button', { name: 'Grid', exact: true });
      await listButton.waitFor();
      const originalUrl = page.url();
      const gridLinks = await page.locator('main a:has(article)').evaluateAll(links => links.map(link => link.href));
      assert.ok(gridLinks.length > 0);
      const posters = await page.locator('main .catalogue-poster-frame').evaluateAll(frames => frames.map(frame => {
        const { width, height } = frame.getBoundingClientRect();
        return { width, height, copies: frame.querySelectorAll('img').length };
      }));
      assert.ok(posters.length > 0 && posters.every(({ width, height, copies }) =>
        width > 0 && Math.abs(height - width * 4 / 3) < 1 && copies <= 1), 'Browse uses a single 3:4 cover frame per game');
      await listButton.press('Enter');
      const rows = page.locator('ol[aria-label="Game results"]');
      await rows.waitFor();
      assert.ok(await gridButton.evaluate(button => document.activeElement === button), 'Mobile layout switch keeps focus and offers Grid after selecting List');
      assert.deepEqual(await rows.locator('a').evaluateAll(links => links.map(link => link.href)), gridLinks);
      assert.equal(await rows.locator('.result-cover').count(), gridLinks.length);
      assert.equal(await rows.locator('.result-score').count(), gridLinks.length);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await gridButton.press('Space');
      await rows.waitFor({ state: 'detached' });
      assert.ok(await listButton.evaluate(button => document.activeElement === button), 'Switch retains focus when returning to Grid');
      assert.equal(page.url(), originalUrl);

      const searchField = page.getByRole('searchbox', { name: 'Search games', exact: true });
      const outageQuery = 'local-outage-fixture';
      const isOutageSearch = url => url.origin === base && url.pathname === '/api/search' && url.searchParams.get('q') === outageQuery;
      const releaseOutage = Promise.withResolvers();
      await page.route(isOutageSearch, async route => {
        await releaseOutage.promise;
        await route.fulfill({ status: 503, json: { success: false, error: 'Simulated local provider outage' } });
      });
      try {
        await Promise.all([
          page.waitForRequest(request => isOutageSearch(new URL(request.url()))),
          searchField.fill(outageQuery),
        ]);
        // Keep the simulated request pending until the loading state is visible.
        await page.getByRole('status', { name: 'Loading games', exact: true }).waitFor({ state: 'visible' });
        const outageResponse = page.waitForResponse(response => isOutageSearch(new URL(response.url())));
        releaseOutage.resolve();
        assert.equal((await outageResponse).status(), 503, 'The simulated search request reached the browser');
      } finally {
        releaseOutage.resolve();
        await page.unroute(isOutageSearch);
      }
      await page.getByText('Browse results are temporarily unavailable', { exact: true }).waitFor();
      await page.screenshot({ path: `${output}/search-error-${theme}-390.png` });
      await searchField.fill('Hades');
      await page.locator('main a[href="/game/ux-fixture-hades"]').first().waitFor();
      const isLaterPage = url => url.pathname === '/api/search' && url.searchParams.get('q') === 'Hades' && url.searchParams.get('page') === '2';
      await page.route(isLaterPage, route => route.fulfill({ status: 503, json: { success: false, error: 'Simulated page outage' } }));
      // Restore a bookmarked page without allowing server rendering to mask its client-side outage.
      await page.evaluate(() => {
        window.history.pushState(window.history.state, '', '/search?q=Hades&page=2');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.getByText('Browse results are temporarily unavailable', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Go to first page' }).click();
      await page.waitForURL(url => url.searchParams.get('q') === 'Hades' && !url.searchParams.has('page'));
      await page.locator('main a[href="/game/ux-fixture-hades"]').first().waitFor();
      await page.unroute(isLaterPage);
      const gameRequests = [];
      const recordGameRequest = request => {
        if (new URL(request.url()).pathname === '/game/ux-fixture-hades') gameRequests.push(request.resourceType());
      };
      page.on('request', recordGameRequest);
      try {
        await page.locator('main a[href="/game/ux-fixture-hades"]').first().click();
        await page.getByRole('heading', { name: 'Hades', exact: true }).waitFor();
        assert.deepEqual(gameRequests, ['document'], 'An anonymous game click must download the document once');
      } finally {
        page.off('request', recordGameRequest);
      }
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.goto(base + '/game/ux-fixture-clair-obscur-expedition-33', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: /Clair Obscur/, level: 1 }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(theme => document.documentElement.classList.contains('light') === (theme === 'light'), theme);
      await page.waitForTimeout(350);
      const heroArt = page.locator('main section').filter({ has: page.getByRole('heading', { name: /Clair Obscur/, level: 1 }) }).last().locator('img').first();
      await heroArt.evaluate(image => image.decode());
      assert.equal(await heroArt.getAttribute('alt'), '', 'Decorative hero does not repeat the adjacent game title');
      assert.ok(await heroArt.evaluate(image => image.naturalWidth > 1), 'Hero artwork decoded');
      await page.screenshot({ path: `${output}/clair-hero-${theme}-768.png` });
      console.log(`PASS ${theme}: explicit reduced motion, missing artwork/long title, slow search and outage recovery`);
      await context.close();
    }
    for (const width of [320, 820, 1024, 1100]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 } });
      const page = await context.newPage();
      await page.goto(base + '/search?q=Hades', { waitUntil: 'domcontentloaded' });
      const bounds = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, right: Math.max(...[...document.querySelectorAll('header a,header button,header input')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.getBoundingClientRect().right)) }));
      assert.ok(!bounds.overflow && bounds.right <= width + 1, `${width}: responsive header and search fit`);
      await page.screenshot({ path: `${output}/search-dark-${width}.png` });
      await context.close();
    }
  }
  mkdirSync('.verification', { recursive: true });
  writeFileSync(`.verification/ux-${supplemental ? 'supplemental' : phase}.json`, JSON.stringify(metrics, null, 2));
  console.log(supplemental ? 'PASS supplemental scenarios and eligible sitemap coverage' : `PASS ${phase}: 60 real page renders captured; no uncaught JavaScript errors`);
} finally {
  await browser?.close();
  for (const id of lists) assert.ifError((await admin.from('lists').delete().eq('id', id)).error);
  for (const id of ids) assert.ifError((await admin.from('games').delete().eq('id', id)).error);
  await sql.end();
}
