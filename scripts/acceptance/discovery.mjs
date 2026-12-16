import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { schema, catalogueRows } from '../../ops/catalogue/database/catalogue-d1.mjs';
import {
  parseDiscoveryBrowse,
  discoveryBrowseQuery,
  discoveryBrowsePage,
} from '../../ops/catalogue/edge/discovery-browse.mjs';
import { SEARCH_GENRE_OPTIONS } from '../../src/lib/utils/search-genres.mjs';
import { reviewedGameMetadata } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { reviewedSteamDiscoveryModes } from '../../src/lib/utils/reviewed-discovery-modes.mjs';
import { hasLegacyWrongSteamBlend } from '../../src/lib/utils/steam-identity.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';

const out = 'output/acceptance';
fs.mkdirSync(out, { recursive: true });
const source = new DatabaseSync(process.argv[2], { readOnly: true });
const rows = source
  .prepare('SELECT detail FROM game')
  .all()
  .map((r) => JSON.parse(r.detail));
source.close();
const games = rows.filter(isPublicContentAllowed);
const db = new DatabaseSync(':memory:');
for (const statement of schema) db.exec(statement);
const generation = 'd'.repeat(64);
db.exec(
  "CREATE TABLE browse_release(slot INTEGER, generation TEXT, modes TEXT); INSERT INTO browse_release VALUES(1,'" +
    generation +
    "','{}')",
);
const put = db.prepare('INSERT INTO game VALUES(?,?,?,?,?,?,?,?,?,?)');
const facet = db.prepare('INSERT INTO facet VALUES(?,?,?,?)');
for (const row of catalogueRows(games, [], new Map())) {
  put.run(...row.game);
  for (const fact of row.facets) facet.run(...fact);
}
const allowed = new Set(games.map((g) => g.id));
const families = {
  'PlayStation 5': 'PlayStation 4',
  'Xbox Series X|S': 'Xbox One',
  'Nintendo Switch': 'Nintendo Switch 2',
};
const platforms = [
  'All',
  'PC',
  'PlayStation 5',
  'PlayStation 4',
  'Xbox Series X|S',
  'Xbox One',
  'Nintendo Switch',
  'Nintendo Switch 2',
  'macOS',
  'Linux',
];
const years = [
  '',
  ...Array.from({ length: new Date().getUTCFullYear() + 6 - 1970 }, (_, i) => String(1970 + i)),
];
const prices = ['All', 'Free', 'Paid'];
if (!process.argv.includes('--visible-prices'))
  prices.push('Free with IAP', 'Free with Ads', 'Subscription', 'Unknown');
const checks = {
  source: rows.length,
  eligible: games.length,
  invalidSlug: 0,
  identityMismatch: 0,
  duplicates: 0,
};
const seen = new Set();
const digest = (ids) => createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 20);
for (const g of rows) {
  if (!/^[a-z0-9-]{1,100}$/.test(g.slug)) checks.invalidSlug++;
  if (seen.has(g.slug) || seen.has(g.id)) checks.duplicates++;
  seen.add(g.slug);
  seen.add(g.id);
}
for (const row of db.prepare('select id,slug,card from game').iterate()) {
  const card = JSON.parse(row.card);
  if (card.id !== row.id || card.slug !== row.slug || !allowed.has(row.id)) checks.identityMismatch++;
}
// The evidence ledgers are inputs. Neither the query builder nor its facet rows
// participate in the reference membership or order calculation.
const ranked = games
  .filter((g) => g.explore_primary_safe !== false && g.cover_image)
  .map((g) => {
    const update = reviewedGameMetadata(g) ?? {};
    return {
      ...g,
      platforms: update.platforms ?? g.platforms,
      price: update.monetization ?? g.monetization,
      year: (update.reviewed_identity_release_date ?? update.release_date ?? g.release_date ?? '').slice(
        0,
        4,
      ),
      genres: new Set(
        [...g.genres, ...(g.tags ?? []).filter((t) => SEARCH_GENRE_OPTIONS.includes(t))].map((t) =>
          t.toLowerCase().trim(),
        ),
      ),
      modes: reviewedSteamDiscoveryModes(g),
      count: hasLegacyWrongSteamBlend(g) ? 0 : g.review_count,
    };
  })
  .sort((a, b) => {
    for (const field of ['verdict_score', 'confidence', 'score']) {
      const av = a[field] ?? -1,
        bv = b[field] ?? -1;
      if (av !== bv) return av > bv ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
  });
const prepared = new Map(),
  summary = {
    checks,
    ranked: ranked.length,
    cases: 0,
    passed: 0,
    pages: 0,
    empty: 0,
    emptyIntermediate: 0,
    returned: 0,
    failures: [],
  };
const fh = fs.openSync(out + '/indexed.tsv', 'w');
fs.writeSync(
  fh,
  'case\tplatform\tprice\tgenre\tyear\tminReviews\tmode\texpected\tactual\tpages\texpectedHash\tactualHash\tlocal\n',
);
let batch = '';
for (const minReviews of ['', '100', '1000', '10000'])
  for (const mode of ['', 'co-op', 'multiplayer']) {
    if (!minReviews && !mode) continue;
    const eligible = ranked.filter(
      (g) => (!minReviews || g.count >= Number(minReviews)) && (!mode || g.modes.includes(mode)),
    );
    for (const platform of platforms)
      for (const monetization of prices)
        for (const genre of ['', ...SEARCH_GENRE_OPTIONS]) {
          const pool = eligible.filter(
            (g) =>
              (platform === 'All' || g.platforms.some((p) => p === platform || p === families[platform])) &&
              (monetization === 'All' || g.price === monetization) &&
              (!genre || g.genres.has(genre.toLowerCase())),
          );
          const grouped = Map.groupBy(pool, (g) => g.year);
          for (const year of years) {
            const expected = (year ? (grouped.get(year) ?? []) : pool).map((g) => g.id);
            const params = new URLSearchParams({
              sort: 'catalogue-rank',
              platform,
              monetization,
              genre,
              year,
            });
            if (mode) params.set('mode', mode);
            if (minReviews) params.set('minReviews', minReviews);
            let page = 0,
              ok = true,
              more = true;
            const ids = [];
            while (more) {
              ++page;
              const request = parseDiscoveryBrowse(params);
              if (!request || page > 500) throw Error(params.toString());
              const query = discoveryBrowseQuery(
                request,
                "json_object('id',g.id,'rank',hits.rank,'slug',g.slug)",
              );
              if (!prepared.has(query.sql)) prepared.set(query.sql, db.prepare(query.sql));
              const result = prepared.get(query.sql).get(...query.params);
              const response = discoveryBrowsePage(result, request, generation, allowed);
              if (
                response.total !== response.items.length ||
                response.totalIsExact ||
                response.page !== page ||
                response.pageSize !== 25 ||
                response.items.length > 25
              )
                ok = false;
              for (const item of response.items) ids.push(item.id);
              more = response.hasMore;
              if (more) {
                if (!response.items.length) summary.emptyIntermediate++;
                params.set('after', response.nextCursor);
                params.set('page', String(page + 1));
              }
            }
            const n = ++summary.cases;
            ok = ok && ids.length === expected.length && ids.every((id, i) => expected[i] === id);
            if (ok) summary.passed++;
            else if (summary.failures.length < 10)
              summary.failures.push({
                n,
                query: params.toString(),
                actual: ids.length,
                expected: expected.length,
              });
            if (!ids.length) summary.empty++;
            summary.pages += page;
            summary.returned += ids.length;
            const hash = digest(expected);
            batch +=
              [
                n,
                platform,
                monetization,
                genre,
                year,
                minReviews,
                mode,
                expected.length,
                ids.length,
                page,
                hash,
                ok ? hash : digest(ids),
                ok ? 'pass' : 'fail',
              ].join('\t') + '\n';
            if (batch.length > 65536) {
              fs.writeSync(fh, batch);
              batch = '';
            }
          }
        }
  }
fs.writeSync(fh, batch);
fs.closeSync(fh);
db.close();
fs.writeFileSync(out + '/indexed.json', JSON.stringify(summary, null, 2));
console.log(summary);
if (summary.cases !== summary.passed || checks.invalidSlug || checks.duplicates || checks.identityMismatch)
  process.exitCode = 1;
