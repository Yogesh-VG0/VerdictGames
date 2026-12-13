import postgres from 'postgres';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const work = process.env.VERDICT_TEST_SUPABASE_WORKDIR;
assert.match(fs.readFileSync(work + '/supabase/config.toml', 'utf8'), /^project_id = "vg_accept_dec13"/m);
const address = new URL(
  JSON.parse(
    execFileSync(
      process.platform === 'win32' ? 'supabase.exe' : 'supabase',
      ['status', '--workdir', work, '-o', 'json'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    ),
  ).DB_URL,
);
assert.equal(address.hostname, '127.0.0.1');
assert.equal(address.port, '55322');
const db = postgres(address.href, { max: 4, prepare: false });
const out = 'output/acceptance';
fs.mkdirSync(out, { recursive: true });
const log = fs.openSync(out + '/explore.jsonl', 'w');
const day = process.argv[2] || new Date().toISOString().slice(0, 10);
const current = Number(day.slice(0, 4));
const hash = (a) => createHash('sha256').update(a.join(',')).digest('hex').slice(0, 20);
const source =
  await db`select id,slug,title,release_date::text,release_status,review_count,platforms,genres,tags,developer,publisher,franchise,steam_app_id,created_at,score,verdict_score,confidence,current_players,explore_primary_safe from public.games`;
const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
for (const g of source) {
  const when = g.release_date,
    status = g.release_status || '';
  g.full = ['released', 'full release'].includes(status.toLowerCase().replace(/[-_]/g, ' '));
  g.pending =
    ['announced', 'coming_soon', 'upcoming', 'tba', 'early_access'].includes(status) ||
    g.tags.some((t) => ['Early Access', 'early access', 'early-access'].includes(t));
  g.ea = [status, ...g.tags, ...g.genres].some(
    (s) => s.toLowerCase().replace(/[-_]/g, ' ') === 'early access',
  );
  g.stem = norm(g.title.replace(/\s*\((19|20)\d\d\)$/, ''));
  g.suffix = /\((19|20)\d\d\)$/.test(g.title);
  const strength = (g.confidence ?? 0) / 2;
  g.quality =
    g.verdict_score > 0
      ? g.verdict_score * (0.5 + strength) + 70 * (0.5 - strength)
      : (g.score * g.review_count + 15000) / (g.review_count + 200);
  g.preference =
    (g.steam_app_id === 4465480 ? -1000 : g.steam_app_id === 730 ? 5000 : 1000) +
    Math.min((g.current_players || 0) / 1000, 500) +
    (g.verdict_score ?? g.score ?? 0) * 2 +
    Math.min(g.review_count / 1000, 200) +
    (g.confidence || 0) * 150 +
    (when ? Math.max(0, 60 - Math.max(0, Date.now() - Date.parse(when)) / 2592000000) : 0);
}
const categories = [
  ['all-time', 0, '', ['default']],
  ['recent', 0, '', ['default', 'rating', 'popular', 'name-asc', 'name-desc', 'oldest', 'added']],
  ['best-of-year', 0, '', ['default', 'name-asc', 'name-desc', 'newest', 'oldest']],
];
for (let year = 1970; year <= current; year++)
  categories.push([
    'popular-in-year',
    year,
    '',
    ['default', 'rating', 'popular', 'name-asc', 'name-desc', 'newest', 'oldest', 'added'],
  ]);
for (const genre of [
  'RPG',
  'Action',
  'Adventure',
  'Shooter',
  'Strategy',
  'Simulation',
  'Puzzle',
  'Racing',
  'Sports',
  'Fighting',
  'Platformer',
  'Indie',
])
  categories.push([
    'genre',
    0,
    genre,
    ['default', 'rating', 'name-asc', 'name-desc', 'newest', 'oldest', 'added'],
  ]);
const tasks = [];
for (const [type, year, genre, sorts] of categories) {
  const pool = source.filter((g) => {
    if (!g.explore_primary_safe || ['cancelled', 'canceled', 'delisted'].includes(g.release_status))
      return false;
    if (type === 'best-of-year') return !g.full && (g.pending || g.release_date > day);
    if (!g.release_date || g.release_date > day) return false;
    if (type === 'genre') return g.genres.includes(genre);
    if (!g.full && (g.ea || g.pending)) return false;
    if (type === 'recent') return Date.parse(day) - Date.parse(g.release_date) <= 30 * 86400000;
    return g.review_count >= 100 && (!year || Number(g.release_date.slice(0, 4)) === year);
  });
  const titles = Map.groupBy(pool, (g) => g.stem),
    chosen = new Map();
  for (const g of pool) {
    const forced = titles
      .get(g.stem)
      .some(
        (v) =>
          v.suffix &&
          !g.suffix &&
          (['publisher', 'developer', 'franchise'].some((f) => norm(v[f]) && norm(v[f]) === norm(g[f])) ||
            Math.abs(Date.parse(v.release_date) - Date.parse(g.release_date)) <= 730 * 86400000),
      );
    const key = [10, 80, 240, 730, 4465480].includes(g.steam_app_id)
      ? 'cs'
      : g.suffix || forced || !g.steam_app_id
        ? 't' + g.stem
        : 's' + g.steam_app_id;
    const old = chosen.get(key);
    if (!old || old.preference < g.preference || (old.preference === g.preference && old.id > g.id))
      chosen.set(key, g);
  }
  for (const sort of sorts) {
    const order =
      sort !== 'default'
        ? sort
        : type === 'recent'
          ? 'newest'
          : ['genre', 'best-of-year'].includes(type)
            ? 'popular'
            : 'rating';
    const comparators = {
      rating: (a, b) => b.quality - a.quality,
      popular: (a, b) => b.review_count - a.review_count,
      'name-asc': (a, b) => a.title.localeCompare(b.title, 'en-US'),
      'name-desc': (a, b) => b.title.localeCompare(a.title, 'en-US'),
      added: (a, b) => b.created_at - a.created_at,
      newest: (a, b) => (b.release_date || '').localeCompare(a.release_date || ''),
      oldest: (a, b) => (a.release_date || '9999').localeCompare(b.release_date || '9999'),
    };
    const ranked = [...chosen.values()]
      .filter((g) => type !== 'genre' || order !== 'rating' || g.review_count >= 100)
      .sort((a, b) => comparators[order](a, b) || a.slug.localeCompare(b.slug, 'en-US'))
      .slice(0, type === 'all-time' ? 250 : undefined);
    for (const platform of [
      '',
      'PC',
      'PlayStation 5',
      'PlayStation 4',
      'Xbox Series X|S',
      'Xbox One',
      'Nintendo Switch',
      'Nintendo Switch 2',
      'Android',
      'iOS',
      'macOS',
      'Linux',
    ]) {
      const expected = ranked
        .map((g, i) => ({ g, i }))
        .filter(
          ({ g }) =>
            !platform ||
            g.platforms.includes(platform) ||
            (platform === 'Xbox Series X|S' && g.platforms.includes('Xbox Series S/X')),
        )
        .map(({ g, i }) => g.slug + (type === 'all-time' ? '#' + (i + 1) : ''));
      tasks.push({ type, year, genre, sort, platform, expected });
    }
  }
}
const summary = { source: source.length, day, cases: tasks.length, pass: 0, fail: 0, pages: 0 };
async function worker() {
  while (tasks.length) {
    const { expected, ...scope } = tasks.shift();
    const { type, year, genre, sort, platform } = scope;
    const actual = [];
    let total,
      pages = 0,
      error;
    try {
      do {
        pages++;
        const [row] =
          await db`select public.explore_catalogue_page(${type},${year},${genre},${platform},${sort},${pages},40,${day}::date) as result`;
        const page = row.result;
        total ??= page.count;
        assert.equal(page.count, total);
        assert.equal(page.rows.length, Math.min(40, Math.max(0, total - 40 * (pages - 1))));
        actual.push(...page.rows.map((g) => g.slug + (type === 'all-time' ? '#' + g.rank : '')));
      } while (actual.length < total && pages < 250);
    } catch (e) {
      error = e.code || 'page mismatch';
    }
    const diff = actual.findIndex((slug, i) => slug !== expected[i]);
    const pass =
      !error &&
      expected.length === total &&
      actual.length === total &&
      diff === -1 &&
      new Set(actual).size === total;
    summary[pass ? 'pass' : 'fail']++;
    summary.pages += pages;
    fs.writeSync(
      log,
      JSON.stringify({
        ...scope,
        pages,
        expected: expected.length,
        total,
        actual: actual.length,
        expectedHash: hash(expected),
        actualHash: hash(actual),
        pass,
        ...(!pass && { error, diff, want: expected[diff], got: actual[diff] }),
      }) + '\n',
    );
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
await db.end();
fs.closeSync(log);
fs.writeFileSync(out + '/explore.json', JSON.stringify(summary));
console.log(summary);
if (summary.fail) process.exitCode = 1;
