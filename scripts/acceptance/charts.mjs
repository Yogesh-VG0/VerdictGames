import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { schema, catalogueRows } from '../../ops/catalogue/database/catalogue-d1.mjs';
import {
  parseDiscoveryBrowse,
  discoveryBrowseQuery,
  discoveryBrowsePage,
} from '../../ops/catalogue/edge/discovery-browse.mjs';
import { reviewedGameMetadata, hasConflictingIgdbIdentity } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { hasLegacyWrongSteamBlend } from '../../src/lib/utils/steam-identity.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import { SEARCH_GENRE_OPTIONS } from '../../src/lib/utils/search-genres.mjs';

const source = new DatabaseSync(process.argv[2], { readOnly: true });
const games = source
  .prepare('select detail from game')
  .all()
  .map((x) => JSON.parse(x.detail))
  .filter(isPublicContentAllowed);
source.close();
const day = process.argv[3] || '2026-12-13',
  generation = 'a'.repeat(64);
const db = new DatabaseSync(':memory:');
const setup = [
  ...schema.slice(0, 2),
  'CREATE TABLE browse_release(slot INTEGER, generation TEXT, modes TEXT)',
  "INSERT INTO browse_release VALUES(1,'" + generation + "','{}')",
];
for (const sql of setup) db.exec(sql);
const put = db.prepare('INSERT INTO game VALUES(?,?,?,?,?,?,?,?,?,?)'),
  facet = db.prepare('INSERT INTO facet VALUES(?,?,?,?)');
for (const row of catalogueRows(games, [], new Map(), { day })) {
  put.run(...row.game);
  for (const posting of row.facets) facet.run(...posting);
}
const allowed = new Set(games.map((g) => g.id));
const eligible = [];
for (const raw of games) {
  const g = { ...raw, ...reviewedGameMetadata(raw) };
  if (g.steam_app_id === null && raw.steam_app_id && g.score_source === 'steam') continue;
  const date = g.reviewed_identity_release_date || g.release_date;
  if (
    !g.explore_primary_safe ||
    !g.cover_image ||
    g.is_provisional ||
    g.verdict_label === 'COMING SOON' ||
    hasLegacyWrongSteamBlend(raw)
  )
    continue;
  if (!(g.verdict_score > 0 && g.verdict_score <= 100 && g.review_count >= 100) || !date || date > day)
    continue;
  const dated = new Date(Date.parse(day) - 31536000000).toISOString().slice(0,10);
  const corroborated = date <= dated && g.rawg_id > 0 && g.rawg_rating > 0 && g.rawg_rating <= 5 &&
    [g.rawg_metacritic, g.igdb_id && !hasConflictingIgdbIdentity(g.steam_app_id,g.igdb_id,g.rawg_id)
      ? g.igdb_rating : null].some(v => v > 0 && v <= 100);
  if (
    g.release_status
      ? !/^(full[ _-])?release[d]?$/i.test(g.release_status)
      : !(corroborated || (g.steam_app_id && g.steam_total_count > 0)) ||
        g.explore_early_access ||
        g.tags?.some((t) => /^early[ _-]access$/i.test(t))
  )
    continue;
  eligible.push({ ...g, date });
}
const output = {
  day,
  source: games.length,
  eligible: eligible.length,
  charts: {},
  cases: 0,
  pages: 0,
  localD1: [],
};
const identity = "json_object('id',g.id,'rank',hits.rank,'slug',g.slug)";
const cached = new Map();
for (const sort of ['highest-rated', 'most-reviewed', 'hidden-gems']) {
  const rows = eligible.filter(
    (g) => sort !== 'hidden-gems' || (g.verdict_score >= 80 && g.review_count <= 999),
  );
  const fields =
    sort === 'most-reviewed' ? ['review_count', 'verdict_score'] : ['verdict_score', 'review_count'];
  rows.sort((a, b) => b[fields[0]] - a[fields[0]] || b[fields[1]] - a[fields[1]] || (a.id < b.id ? -1 : 1));
  output.charts[sort] = { count: rows.length, before2010: rows.filter((g) => g.date < '2010').length };
  if (sort === 'highest-rated') {
    const pools = new Map();
    for (const game of rows) {
      const key = game.steam_total_count > 0 && game.steam_app_id ? 's' + game.steam_app_id :
        game.igdb_id ? 'i' + game.igdb_id : game.id;
      if (!pools.has(key)) pools.set(key, game);
    }
    const top = [...pools.values()].slice(0, 250);
    assert.equal(top.length, 250);
    output.top250 = { before2010: top.filter(g => g.date < '2010').length, platforms: {} };
    for (const platform of ['All','PC','PlayStation 5','PlayStation 4','Xbox Series X|S','Xbox One',
      'Nintendo Switch','Nintendo Switch 2','Android','iOS','macOS','Linux']) {
      for (const denied of [[], [top[0].id, top[20].id]]) {
        const expected = top.flatMap((g, i) => !denied.includes(g.id) && (platform === 'All' ||
          g.platforms?.includes(platform) || platform === 'Xbox Series X|S' && g.platforms?.includes('Xbox Series S/X'))
          ? [{ id: g.id, rank: i + 1, slug: g.slug }] : []);
        if (!denied.length) output.top250.platforms[platform] = expected.length;
        for (let page = 1; page <= 13; page++) {
          const req = parseDiscoveryBrowse(new URLSearchParams({ sort: 'verdict-250', platform, page: String(page) }));
          const q = discoveryBrowseQuery({ ...req, denied: JSON.stringify(denied) }, identity);
          const actual = discoveryBrowsePage(db.prepare(q.sql).get(...q.params), req, generation, allowed);
          assert.equal(actual.total, expected.length);
          assert.equal(actual.hasMore, page * 20 < expected.length);
          assert.deepEqual(actual.items, expected.slice((page - 1) * 20, page * 20));
        }
      }
    }
  }
  const scopes = [
    {},
    ...[
      'PC',
      'PlayStation 5',
      'PlayStation 4',
      'Xbox Series X|S',
      'Xbox One',
      'macOS',
      'Linux',
      'Nintendo Switch',
      'Nintendo Switch 2',
    ].map((platform) => ({ platform })),
    ...SEARCH_GENRE_OPTIONS.map((genre) => ({ genre })),
    ...Array.from({ length: Number(day.slice(0, 4)) - 1969 }, (_, i) => ({ year: String(1970 + i) })),
    { developer: rows.find(g => g.developer).developer.toUpperCase() },
    { publisher: rows.find(g => g.publisher).publisher },
    ...rows.filter(g => g.developer && g.publisher).slice(0, 3).map(g => ({
      developer: g.developer, publisher: g.publisher, year: g.date.slice(0, 4), minScore: '1'
    })),
    { fromYear: '1995', toYear: '2015', minScore: '81', platform: 'PC' },
    { fromYear: '2010', toYear: '2010' }, { toYear: '2010' }, { fromYear: '2019' }, { minScore: '90' },
    { year: '2020', genre: 'Action', platform: 'PC' },
    { monetization: 'Free' }, { monetization: 'Unknown' },
    { minReviews: '10000', platform: 'PC' },
  ];
  for (const scope of scopes) {
    const member = {
      'PlayStation 5': 'PlayStation 4',
      'Xbox Series X|S': 'Xbox One',
      'Nintendo Switch': 'Nintendo Switch 2',
    }[scope.platform];
    const expected = rows
      .filter(
        (g) =>
          (!scope.monetization || g.monetization === scope.monetization) &&
          (!scope.developer || g.developer.normalize().toLowerCase().trim() === scope.developer.normalize().toLowerCase().trim()) &&
          (!scope.publisher || g.publisher.normalize().toLowerCase().trim() === scope.publisher.normalize().toLowerCase().trim()) &&
          (!scope.fromYear || g.date.slice(0, 4) >= scope.fromYear) &&
          (!scope.toYear || g.date.slice(0, 4) <= scope.toYear) &&
          (!scope.minScore || g.verdict_score >= Number(scope.minScore)) &&
          (!scope.year || g.date.startsWith(scope.year)) &&
          (!scope.genre || [...g.genres, ...(g.tags ?? [])].includes(scope.genre)) &&
          (!scope.platform || g.platforms.some((p) => p === scope.platform || p === member)) &&
          (!scope.minReviews || g.review_count >= Number(scope.minReviews)),
      )
      .map((g) => g.id);
    const params = new URLSearchParams({ sort, ...scope }),
      actual = [];
    for (let n = 1; n <= 10000; n++) {
      const req = parseDiscoveryBrowse(params);
      const query = discoveryBrowseQuery(req, identity);
      if (!cached.has(query.sql)) cached.set(query.sql, db.prepare(query.sql));
      const page = discoveryBrowsePage(cached.get(query.sql).get(...query.params), req, generation, allowed);
      actual.push(...page.items.map((i) => i.id));
      output.pages++;
      if (!page.hasMore) break;
      params.set('page', String(n + 1));
      params.set('after', page.nextCursor);
    }
    const mismatch = actual.findIndex((id, i) => expected[i] !== id);
    assert.ok(
      mismatch < 0 && actual.length === expected.length,
      JSON.stringify({
        sort,
        scope,
        mismatch,
        actual: actual.length,
        expected: expected.length,
        bad: actual[mismatch],
        want: expected[mismatch],
      }),
    );
    output.cases++;
  }
}
if (process.env.VG_LOCAL_D1 === '1') {
  const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.url)('miniflare');
  const options = {
    host: '127.0.0.1',
    modules: true,
    script: 'export default {fetch(){return new Response("local")}}',
    d1Databases: ['DB'],
    compatibilityDate: '2025-09-01',
  };
  const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
  try {
    const local = await mf.getD1Database('DB');
    for (const sql of setup) await local.prepare(sql).run();
    for (const [table, select] of [
      ['game', "select id,slug,title,'',developer_key,publisher_key,rank,card,'{}',facets from game"],
      ['facet', 'select kind,key,rank,game_id from facet'],
    ]) {
      const stmt = db.prepare(select);
      stmt.setReturnArrays(true);
      const rows = stmt.all();
      const insert = local.prepare(
        'INSERT INTO ' +
          table +
          ' SELECT ' +
          rows[0].map((_, i) => 'value->>' + i).join(',') +
          ' FROM json_each(?)',
      );
      for (let i = 0; i < rows.length; i += 300)
        await insert.bind(JSON.stringify(rows.slice(i, i + 300))).run();
    }
    for (const input of [
      'sort=verdict-250&page=1',
      'sort=verdict-250&page=13',
      'sort=highest-rated&fromYear=1995&toYear=2015&minScore=81&platform=PC',
      'sort=highest-rated&developer=Valve+Software',
      'sort=highest-rated',
      'sort=most-reviewed&platform=PC',
      'sort=hidden-gems&genre=Action',
      'sort=highest-rated&platform=Nintendo+Switch&year=2021&genre=Action&mode=co-op&minReviews=1000&monetization=Paid',
      'sort=catalogue-rank&year=2020&minReviews=100&monetization=Unknown',
      'sort=catalogue-rank&year=2020&minReviews=100&monetization=Subscription',
    ]) {
      const req = parseDiscoveryBrowse(new URLSearchParams(input));
      if (req.chart === 'verdict-250') req.denied = '[]';
      for (const baseline of input.startsWith('sort=catalogue-rank') ? [true, false] : [false]) {
        const query = discoveryBrowseQuery(
          baseline ? { ...req, filters: [...req.filters.slice(1), req.filters[0]] } : req,
          identity,
        );
        const result = await local
          .prepare(query.sql)
          .bind(...query.params)
          .all();
        const row = result.results[0];
        assert.deepEqual(
          JSON.parse(row.identities),
          JSON.parse(db.prepare(query.sql).get(...query.params).identities),
        );
        if (req.chart === 'verdict-250') assert.ok(result.meta.rows_read <= 640);
        output.localD1.push({
          input,
          baseline,
          read: result.meta.rows_read,
          written: result.meta.rows_written,
          ms: result.meta.duration,
          scanned: row.scanned,
          hits: JSON.parse(row.identities).length,
        });
      }
    }
  } finally {
    await mf.dispose();
  }
}
fs.mkdirSync('output/acceptance', { recursive: true });
fs.writeFileSync('output/acceptance/charts.json', JSON.stringify(output, null, 2));
console.log(output);
