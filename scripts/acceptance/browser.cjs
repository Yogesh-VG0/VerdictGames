/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS resolves the operator Playwright install via NODE_PATH. */
const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createClient } = require('@supabase/supabase-js'),
  pw = require('playwright');
/* eslint-enable @typescript-eslint/no-require-imports */
const base = 'http://127.0.0.1:3100',
  out = 'output/acceptance',
  dir = process.env.VERDICT_TEST_SUPABASE_WORKDIR;
assert.match(fs.readFileSync(dir + '/supabase/config.toml', 'utf8'), /^project_id = "vg_accept_dec13"/m);
const status = JSON.parse(
  execFileSync(
    process.platform === 'win32' ? 'supabase.exe' : 'supabase',
    ['status', '--workdir', dir, '-o', 'json'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ),
);
assert.equal(status.API_URL, 'http://127.0.0.1:55321');
const admin = createClient(status.API_URL, status.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const run = crypto.randomBytes(4).toString('hex'),
  email = 'qa' + run + '@example.test',
  password = crypto.randomBytes(24).toString('hex') + '!AZ';
const insert = async (table, data) => {
  let r = await admin.from(table).insert(data).select('id').single();
  assert.ifError(r.error);
  return r.data.id;
};
const routes = JSON.parse(fs.readFileSync(out + '/routes.json'))
  .routes.filter((r) => r.type === 'page')
  .map((r) => r.url);
const cleanup = [];
const widths = [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920];
const shots = out + '/screens';
fs.mkdirSync(shots, { recursive: true });
const append = (name, row) => fs.appendFileSync(out + '/' + name + '.jsonl', JSON.stringify(row) + '\n');
const retry = process.argv.includes('--retry');
const access = process.argv.includes('--accessibility');
const auditTheme = process.argv.includes('--dark') ? 'dark' : 'light';
const auditFile = auditTheme === 'dark' ? 'accessibility-dark' : 'accessibility';
const singleEngine = access && process.argv.find((arg) => arg.startsWith('--engine='))?.slice(9);
if (singleEngine) assert.ok(['chromium', 'firefox', 'webkit'].includes(singleEngine));
if (access && !singleEngine) fs.writeFileSync(out + '/' + auditFile + '.jsonl', '');
const read = (name) =>
  fs
    .readFileSync(out + '/' + name + '.jsonl', 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map(JSON.parse);
const incomplete = new Set();
const key = (engine, template) => engine + ' ' + template;
if (retry) {
  const layouts = read('layouts');
  for (const r of read('templates')) {
    const rows = layouts.filter((x) => x.engine === r.engine && x.template === r.template);
    if (r.error || rows.length !== 18 || rows.some((x) => x.light !== (x.theme === 'light')))
      incomplete.add(key(r.engine, r.template));
  }
}
const flagged = access
  ? new Set(
      read('layouts')
        .filter((x) => x.nameCandidates)
        .map((x) => x.template),
    )
  : new Set();
for (const file of access ? [] : ['layouts', 'templates']) {
  const previous = retry ? read(file).filter((r) => !incomplete.has(key(r.engine, r.template))) : [];
  fs.writeFileSync(out + '/' + file + '.jsonl', previous.map((r) => JSON.stringify(r) + '\n').join(''));
}
async function runBrowser(engine, targets) {
  if (singleEngine && engine !== singleEngine) return;
  if (retry && ![...incomplete].some((x) => x.startsWith(engine + ' '))) return;
  const b = await pw[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    const context = await b.newContext({
      viewport: { width: 1440, height: 960 },
      reducedMotion: 'reduce',
      colorScheme: auditTheme,
    });
    const images = new Set();
    await context.route('**/*', (route) => {
      const r = route.request(),
        u = new URL(r.url());
      if (r.resourceType() === 'image') {
        if (images.size >= 60 && !images.has(r.url())) return route.abort();
        images.add(r.url());
        if (
          u.hostname !== '127.0.0.1' &&
          !/^(?:images\.igdb\.com|shared\.fastly\.steamstatic\.com|media\.rawg\.io|cdn\.akamai\.steamstatic\.com)$/.test(
            u.hostname,
          )
        )
          return route.abort();
      } else if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return route.abort();
      return route.continue();
    });
    const p = await context.newPage();
    p.setDefaultTimeout(8000);
    let errors = [],
      requests = [],
      status;
    p.on('pageerror', (e) => errors.push(e.name));
    p.on('response', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/')) requests.push([u.pathname, r.status()]);
    });
    await p.goto(base + '/library', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(900);
    await p.getByRole('button', { name: 'Sign In to Get Started' }).click();
    const dialog = p.getByRole('dialog');
    await dialog.getByLabel('Email', { exact: true }).fill(email);
    await dialog.getByLabel('Password', { exact: true }).fill(password);
    await dialog.locator('button[type=submit]').click();
    await p
      .locator('#desktop-profile-button')
      .waitFor({ timeout: 18000 })
      .catch((error) => {
        console.warn(engine, requests);
        throw error;
      });
    // Keep this layout sweep separate from login, logout and isolation checks.
    // Replay only the current context's read-only profile for this fixed user.
    const me = await context.request.get(base + '/api/auth/me');
    assert.equal(me.status(), 200);
    const body = await me.body();
    await context.route(base + '/api/auth/me', (r) =>
      r.fulfill({ body, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' } }),
    );
    for (const template of [
      ...routes,
      '/missing-page',
      '/game/missing-acceptance-game',
      '/search?sort=top-rated',
      '/search?tab=deals',
      '/search?tab=free',
      '/search?q=no-match-zzzzqa',
      '/search?sort=catalogue-rank&minReviews=1000',
      '/explore?type=popular-in-year',
      '/explore?type=genre',
      '/explore?type=recent',
      '/explore?type=all-time&sort=rating',
    ]) {
      const path = targets[template] ?? template;
      if (access && process.argv.includes('--scheduler') && template !== '/admin/scheduler') continue;
      if (access && engine !== 'chromium' && !flagged.has(template)) continue;
      if (retry && !incomplete.has(key(engine, template))) continue;
      requests = [];
      errors = [];
      try {
        await p.setViewportSize({ width: 1440, height: 920 });
        const response = await p.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 25000 });
        status = response.status();
        await p.waitForTimeout(650);
        await p.locator('main').first().waitFor({ state: 'attached', timeout: 3500 });
        if (access) {
          await p.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
          for (const width of [390, 1440]) {
            await p.setViewportSize({ width, height: 920 });
            await p.waitForTimeout(350);
            const result = await p.evaluate(async (contrast) => {
              const rules = [
                'button-name',
                'link-name',
                'select-name',
                'label',
                'aria-input-field-name',
                'image-alt',
                'aria-command-name',
                'aria-required-attr',
                'aria-valid-attr-value',
                'duplicate-id-aria',
                'aria-hidden-focus',
                'scrollable-region-focusable',
                'nested-interactive',
              ];
              if (contrast) rules.push('color-contrast');
              const { violations, incomplete, passes } = await window.axe.run(document, {
                runOnly: { type: 'rule', values: rules },
              });
              return {
                passes: passes.map((v) => v.id),
                incomplete: incomplete.map((v) => v.id),
                violations: violations.map((v) => ({
                  id: v.id,
                  count: v.nodes.length,
                  nodes: v.nodes
                    .slice(0, 5)
                    .map((n) => ({ selector: n.target, reason: n.failureSummary.slice(0, 300) })),
                })),
              };
            }, engine === 'chromium');
            const theme = await p.evaluate(() =>
              document.documentElement.classList.contains('light') ? 'light' : 'dark',
            );
            append(auditFile, { engine, template, status, width, theme, ...result });
          }
          console.log(engine, template, 'accessibility');
          continue;
        }
        const dom = await p.evaluate(() => {
          const main = document.querySelector('main');
          const label = (e) =>
            (
              e.getAttribute('aria-label') ||
              e.getAttribute('title') ||
              e.innerText ||
              e.name ||
              e.placeholder ||
              e.querySelector('img')?.alt ||
              ''
            )
              .trim()
              .slice(0, 90);
          return {
            title: document.title,
            canonical: document.querySelector('link[rel=canonical]')?.href?.split('?')[0],
            headings: [...main.querySelectorAll('h1,h2,h3')].map(label).slice(0, 50),
            links: [...document.links].map((a) => [
              label(a),
              a.origin === location.origin ? a.pathname + a.search : a.origin,
            ]),
            controls: [...document.querySelectorAll('button,select,input,textarea,summary,[role=tab]')].map(
              (e) => [e.tagName, label(e), e.id, e.type, e.disabled],
            ),
            body: main.innerText.length,
            alerts: [...main.querySelectorAll('[role=alert],[role=status]')].map(label),
            articles: main.querySelectorAll('article').length,
          };
        });
        append('templates', {
          engine,
          template,
          status,
          final: new URL(p.url()).pathname,
          requests,
          errors,
          ...dom,
        });
        for (const theme of ['light', 'dark']) {
          await p.emulateMedia({ colorScheme: theme });
          const matches = (t) => document.documentElement.classList.contains('light') === (t === 'light');
          if (!(await p.waitForFunction(matches, theme, { timeout: 1200 }).catch(() => null))) {
            await p
              .getByRole('button', { name: 'Switch to ' + theme + ' mode' })
              .first()
              .click();
            await p.waitForFunction(matches, theme, { timeout: 3500 });
          }
          for (const width of widths) {
            await p.setViewportSize({ width, height: 900 });
            const state = await p.evaluate(async () => {
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const root = document.documentElement,
                main = document.querySelector('main');
              const controls = [
                ...document.querySelectorAll(
                  'button,a[href],select,summary,textarea,input:not([type=hidden])',
                ),
              ].filter((el) => el.getClientRects().length);
              const missing = controls.filter(
                (e) =>
                  !(
                    e.getAttribute('aria-label') ||
                    e.getAttribute('aria-labelledby') ||
                    e.innerText?.trim() ||
                    e.querySelector('img[alt]:not([alt=""])') ||
                    e.title ||
                    e.labels?.length ||
                    e.closest('label')
                  ),
              );
              return {
                light: root.classList.contains('light'),
                overflow: root.scrollWidth - innerWidth,
                main: main?.innerText.length || 0,
                controls: controls.length,
                nameCandidates: missing.length,
                errors: document.querySelectorAll('main [role=alert]').length,
              };
            });
            append('layouts', { engine, template, width, theme, status, ...state, jsErrors: errors.length });
            if (state.light !== (theme === 'light') || state.overflow > 0 || errors.length)
              process.exitCode = 1;
            if (
              engine === 'chromium' &&
              ((width === 390 && theme === 'light') || (width === 1440 && theme === 'dark')) &&
              !/settings|auth|reset|admin\/users|profile/.test(template)
            )
              await p
                .screenshot({
                  path: shots + '/' + template.replace(/\W/g, '_') + width + '.jpg',
                  quality: 65,
                  timeout: 3500,
                })
                .catch(() => {});
          }
        }
        console.log(engine, template, status, dom.body);
      } catch (e) {
        process.exitCode = 1;
        append(access ? auditFile : 'templates', { engine, template, error: e.name });
        console.log('ERROR', engine, template, e.name);
      }
    }
  } finally {
    await b.close();
  }
}
(async () => {
  let user;
  try {
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { preferred_username: 'qa' + run, full_name: 'Local Reviewer' },
    });
    assert.ifError(created.error);
    user = created.data.user.id;
    const profile = await admin
      .from('profiles')
      .update({ role: 'admin' })
      .eq('auth_id', user)
      .select('id,username')
      .single();
    assert.ifError(profile.error);
    const owner = profile.data.id;
    const games = (
      await admin.from('games').select('id,slug').in('slug', ['hades', 'hollow-knight', 'elden-ring'])
    ).data;
    assert.equal(games.length, 3);
    const pub = await insert('lists', {
      title: 'Local showcase',
      slug: 'public-' + run,
      description: 'Three contrasting adventures',
      curated_by: 'Local Reviewer',
      is_public: true,
    });
    cleanup.push(['lists', pub]);
    const priv = await insert('lists', {
      title: 'Weekend picks',
      slug: 'private-' + run,
      owner_id: owner,
      curated_by: 'Local Reviewer',
      is_public: false,
    });
    cleanup.push(['lists', priv]);
    for (const id of [pub, priv])
      assert.ifError(
        (
          await admin
            .from('list_items')
            .insert(games.map((g, position) => ({ list_id: id, position, game_id: g.id })))
        ).error,
      );
    assert.ifError(
      (
        await admin.from('user_games').insert(
          games.map((g, i) => ({
            user_id: owner,
            game_id: g.id,
            status: ['playing', 'completed', 'wishlist'][i],
          })),
        )
      ).error,
    );
    const editorial = await insert('editorial_reviews', {
      game_id: games[0].id,
      author_id: owner,
      title: 'Local editorial fixture',
      content: 'A local review of the game for reader interface checks.',
      score: 88,
      verdict_label: 'MUST PLAY',
      is_published: true,
      published_at: new Date().toISOString(),
    });
    cleanup.push(['editorial_reviews', editorial]);
    const targets = {
      '/admin/games/[id]': '/admin/games/' + games[0].id,
      '/admin/editorial/[id]': '/admin/editorial/' + editorial,
      '/game/[slug]': '/game/hades',
      '/developers/[slug]': '/developers/supergiant-games',
      '/profile/[username]': '/profile/' + profile.data.username,
      '/library/lists/[slug]': '/library/lists/private-' + run,
      '/lists/[slug]': '/lists/public-' + run,
      '/compare': '/compare?g1=hades&g2=hollow-knight',
    };
    const results = await Promise.allSettled(
      ['chromium', 'firefox', 'webkit'].map((engine) => runBrowser(engine, targets)),
    );
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  } finally {
    for (const [table, id] of cleanup.reverse())
      assert.ifError((await admin.from(table).delete().eq('id', id)).error);
    if (user) assert.ifError((await admin.auth.admin.deleteUser(user)).error);
  }
})().catch((e) => {
  console.error(e.name, e.message.split('\n')[0].slice(0, 130));
  process.exitCode = 1;
});
