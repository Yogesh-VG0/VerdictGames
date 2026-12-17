import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../../../../src/lib/utils/game-slug-redirects.mjs';
import { catalogueDeveloperSlugs } from '../../publication/visibility-export.mjs';
import { renderCatalogueAudit } from './render-documents.mjs';

const [snapshot, sitemap, directory, ...overlays] = process.argv.slice(2);
assert.ok(snapshot && sitemap && directory, 'Supply an existing public D1 snapshot, catalogue sitemap and local output directory');
const db = new DatabaseSync(snapshot, { readOnly: true });
const games = new Map(db.prepare('SELECT slug, detail FROM game ORDER BY slug').all().map(row => [row.slug, JSON.parse(row.detail)]));
db.close();

for (const path of overlays) {
  const input = JSON.parse(readFileSync(path, 'utf8'));
  for (const row of Array.isArray(input) ? input : [input]) {
    assert.ok(!games.has(row.slug) || games.get(row.slug).id === row.id, `Identity mismatch: ${row.slug}`);
    games.set(row.slug, row);
  }
}

const xml = readFileSync(sitemap, 'utf8');
const gameSlugs = [...xml.matchAll(/<loc>https:\/\/www\.verdict\.games\/game\/([a-z0-9-]+)<\/loc>/g)].map(match => match[1]);
assert.ok(gameSlugs.length && new Set(gameSlugs).size === gameSlugs.length, 'No canonical routes or duplicate sitemap routes');
const admitted = gameSlugs.map(slug => {
  const game = games.get(slug);
  assert.ok(game?.slug === slug, `No verified record for ${slug}`);
  return game;
});

const providerIds = new Map();
const malformed = [];
const coverage = { missingCover: 0, missingHeader: 0, missingGenre: 0, missingPlatforms: 0, noReviews: 0 };
for (const game of admitted) {
  for (const key of ['steam_app_id', 'rawg_id', 'igdb_id']) {
    const id = game[key];
    if (id == null) continue;
    if (!Number.isSafeInteger(id) || id < 1) malformed.push({ slug: game.slug, field: key });
    const lookup = key + ':' + id;
    const owners = providerIds.get(lookup) ?? [];
    owners.push(game.slug);
    providerIds.set(lookup, owners);
  }
  for (const [key, entries] of Object.entries({ cover_image: [game.cover_image], header_image: [game.header_image], screenshots: game.screenshots })) {
    if (!Array.isArray(entries) || entries.some(url => {
      if (url === '' || url == null) return false;
      try { return typeof url !== 'string' || !/^https?:$/.test(new URL(url).protocol); }
      catch { return true; }
    })) malformed.push({ slug: game.slug, field: key });
  }
  coverage.missingCover += !game.cover_image;
  coverage.missingHeader += !game.header_image;
  coverage.missingGenre += !game.genres?.length;
  coverage.missingPlatforms += !game.platforms?.length;
  coverage.noReviews += !(game.review_count > 0);
}
const aliases = Object.entries(GAME_DETAIL_SLUG_REDIRECTS).map(([alias, target]) => ({
  alias, target, listed: gameSlugs.includes(target), canonicalCollision: games.has(alias),
}));
assert.ok(aliases.every(alias => !alias.canonicalCollision), 'Redirect aliases must not collide with canonical records');
const inputFile = join(directory, 'render-input.json');
writeFileSync(inputFile, JSON.stringify({ games: admitted, gameSlugs, developerSlugs: catalogueDeveloperSlugs(admitted) }), { flag: 'wx' });
const reportFile = join(directory, 'report.json');
const report = { eligible: gameSlugs.length, excludedSnapshotRecords: [...games.keys()].filter(slug => !gameSlugs.includes(slug)),
  coverage, malformed, aliases, sharedProviderIdentifiers: [...providerIds].filter(([, owners]) => owners.length > 1) };
writeFileSync(reportFile, JSON.stringify(report, null, 2));
const rendered = renderCatalogueAudit(inputFile, join(directory, 'build'));
Object.assign(report, { rendered: rendered.routes.length, runtimeAssets: Object.keys(rendered.hashes).length - rendered.routes.length });
writeFileSync(reportFile, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ eligible: report.eligible, rendered: report.rendered, runtimeAssets: report.runtimeAssets, malformed: malformed.length }));
