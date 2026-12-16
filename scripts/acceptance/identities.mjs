import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import {
  reviewedGameMetadata,
  hasConflictingIgdbIdentity,
} from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
const source = new DatabaseSync(process.argv[2], { readOnly: true });
const rows = source
  .prepare('SELECT detail FROM game')
  .all()
  .map((r) => JSON.parse(r.detail));
source.close();
const groups = (key) =>
  Map.groupBy(
    rows.filter((r) => r[key]),
    (r) => r[key],
  );
const steam = groups('steam_app_id'),
  igdb = groups('igdb_id');
const evidence = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
assert.equal(evidence.published, false);
assert.ok(evidence.evidence.length <= 20000);
const history = new Map(evidence.evidence.map((x) => [x.id, x]));
assert.equal(history.size, evidence.evidence.length);
const out = 'output/acceptance/';
fs.mkdirSync(out, { recursive: true });
const queue = [];
const summary = {
  source: rows.length,
  checkedAt: evidence.checkedAt,
  receiptRows: history.size,
  matches: 0,
  releaseEvidence: 0,
  platformEvidence: 0,
  playtime: 0,
  unambiguousTime: 0,
  fields: {},
  groups: {},
  next: [],
};
for (const [key, map] of [
  ['steam', steam],
  ['igdb', igdb],
]) {
  const shared = [...map.values()].filter((items) => items.length > 1);
  summary.groups[key] = {
    shared: shared.length,
    records: shared.flat().length,
    withExclusion: shared.filter((items) =>
      items.some((g) =>
        key === 'steam'
          ? isLegacySharedSteamListing(g.slug, g.steam_app_id)
          : hasConflictingIgdbIdentity(g.steam_app_id, g.igdb_id, g.rawg_id),
      ),
    ).length,
  };
}
for (const g of rows) {
  const m = reviewedGameMetadata(g);
  const check = history.get(g.id);
  const match = check && check.slug === g.slug && check.igdbId === g.igdb_id;
  const multipleSteam = steam.get(g.steam_app_id)?.length > 1,
    multipleIgdb = igdb.get(g.igdb_id)?.length > 1;
  const wrongIgdb = hasConflictingIgdbIdentity(g.steam_app_id, g.igdb_id, g.rawg_id);
  const exact = !!g.igdb_id && !wrongIgdb && !multipleIgdb && isPublicContentAllowed(g);
  const time =
    match &&
    check.state === 'compare-current' &&
    check.metric === 'hastily' &&
    check.provider === 'igdb' &&
    check.creditsSeconds > 0 &&
    check.totalSubmissions > 0;
  if (match) {
    summary.matches++;
    if (check.igdb?.platformIds?.length) summary.platformEvidence++;
    if (check.igdb?.releases?.length) summary.releaseEvidence++;
    if (time) summary.playtime++;
    if (time && exact) summary.unambiguousTime++;
  }
  const missing = ['platforms', 'genres', 'developer', 'publisher'].filter((k) => !g[k]?.length);
  const fields = [...missing];
  if (multipleSteam) fields.push('sharedSteam');
  if (multipleIgdb) fields.push('sharedIgdb');
  if (wrongIgdb) fields.push('rejectedIgdb');
  if (g.monetization === 'Free' && g.is_free === false)
    fields.push(m.monetization === 'Unknown' ? 'delistedPriceUnknown' : m.monetization ? 'projectedPriceCorrection' : 'priceConflict');
  if (/\b(?:deluxe|ultimate|complete edition|definitive edition|remaster(?:ed)?)\b/i.test(g.title))
    fields.push('edition');
  if (
    /\b(?:demo|soundtrack|wallpaper|benchmark|dedicated server|utility|artbook|editor|sdk|software|bundle|season pass|playtest|toolkit)\b/i.test(
      g.title,
    )
  )
    fields.push('type');
  for (const k of fields) summary.fields[k] = (summary.fields[k] || 0) + 1;
  if (!fields.length) continue;
  queue.push({
    id: g.id,
    slug: g.slug,
    steam: g.steam_app_id,
    igdb: g.igdb_id,
    rawg: g.rawg_id,
    release: g.release_date,
    fields,
    reviewed: Object.keys(m),
    canInspectMetadata:
      exact &&
      missing.length > 0 &&
      !multipleSteam &&
      !fields.includes('edition') &&
      !fields.includes('type'),
    match: !!match,
  });
}
summary.next = queue
  .filter((x) => x.canInspectMetadata)
  .sort((a, b) => b.fields.length - a.fields.length || a.id.localeCompare(b.id))
  .slice(0, 8)
  .map(({ id, slug, igdb }) => ({ id, slug, igdb }));
fs.writeFileSync(out + 'identity-queue.jsonl', queue.map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.writeFileSync(out + 'identity-summary.json', JSON.stringify(summary, null, 2));
console.log({ ...summary, next: summary.next.length });
