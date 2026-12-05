import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isPremiumHeroArtwork, isSteamPortraitArtwork } from '../src/lib/utils/artwork-policy.mjs';
import { editorialExclusion } from '../src/lib/utils/editorial-eligibility.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../src/lib/utils/game-slug-redirects.mjs';

const [input, snapshot, output] = process.argv.slice(2);
if (!input || !snapshot || !output) throw new Error('Supply a surface capture, projected D1 snapshot, and output directory.');
await mkdir(output, { recursive: true });
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const fields = await json(join(snapshot, 'columns.json'));
const receipt = await json(join(input, 'capture.json'));
const sitemap = await readFile(join(input, 'sitemap-catalogue.xml'), 'utf8');
const canonicalSlugs = new Set([...sitemap.matchAll(/<loc>https:\/\/www\.verdict\.games\/game\/([a-z0-9-]+)<\/loc>/g)].map(match => match[1]));
const arrayFields = new Set(['platforms', 'genres', 'tags']);
const catalogue = new Map();
for (const file of (await readdir(snapshot)).filter(file => /^page-\d+\.json$/.test(file)).sort()) {
  for (const values of await json(join(snapshot, file))) {
    const game = Object.fromEntries(fields.map((name, index) =>
      [name, arrayFields.has(name) && typeof values[index] === 'string' ? JSON.parse(values[index]) : values[index]]));
    if (catalogue.has(game.slug)) throw new Error('Duplicate canonical slug in D1 capture');
    catalogue.set(game.slug, game);
  }
}

function https(value) {
  try {
    const link = new URL(value);
    return link.protocol === 'https:' && !link.username && !link.password;
  } catch { return false; }
}

function artworkRole(url, steamId) {
  if (!https(url)) return url ? 'invalid URL' : 'missing';
  if (isSteamPortraitArtwork(url, steamId) || new URL(url).hostname === 'images.igdb.com' && /\/t_cover_/.test(url)) return 'portrait';
  if (isPremiumHeroArtwork(url, steamId)) return 'promotional source';
  if (/screenshot|\/ss_[a-z0-9]/i.test(url)) return 'screenshot';
  if (/\/header\.(jpg|webp|png)/i.test(url)) return 'store banner';
  return 'orientation unverified';
}

const artwork = new Map();
try {
  for (const item of await json(join(input, '..', 'art-sources', 'sizes.json'))) {
    if (item.width && item.height) artwork.set(new URL(item.url).pathname.split('/').at(-1).replace(/\.[^.]+$/, ''),
      { nativeWidth: item.width, nativeHeight: item.height });
  }
} catch { /* Native dimensions are optional evidence. */ }

const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const today = receipt.date;
const review = [];
const providerOwners = new Map();
for (const slug of canonicalSlugs) {
  const game = catalogue.get(slug);
  const issues = [];
  if (!game) issues.push('No record in projected D1 snapshot');
  else {
    if (!validId.test(game.id) || !game.title?.trim()) issues.push('Invalid canonical identity');
    for (const provider of ['steam_app_id', 'rawg_id', 'igdb_id']) {
      if (game[provider] == null) continue;
      if (!Number.isSafeInteger(game[provider]) || game[provider] < 1) issues.push('Invalid ' + provider);
      const key = provider + ':' + game[provider];
      if (!providerOwners.has(key)) providerOwners.set(key, []);
      providerOwners.get(key).push(slug);
    }
    if (game.release_date && !/^\d{4}-\d{2}-\d{2}$/.test(game.release_date)) issues.push('Unexpected stored release date');
    for (const field of ['cover_image', 'header_image']) if (game[field] && !https(game[field])) issues.push('Invalid ' + field);
    if (game.is_free === 0 && game.monetization === 'Free') issues.push('Conflicting free-to-play fields');
  }
  review.push({ slug, id: game?.id, outcome: issues.length ? 'fail' : 'pass', issues });
}

const placements = [];
function append(surface, records, contract) {
  const seen = new Set();
  for (const [index, value] of (records ?? []).entries()) {
    const item = value.game ?? value;
    const slug = item.gameSlug ?? item.slug;
    const row = catalogue.get(slug);
    const identity = item.catalogueId ?? (validId.test(item.id ?? '') ? item.id : null);
    const date = item.releaseDate ?? item.released ?? row?.release_date;
    const image = item.headerImage && surface === 'homepage:hero' ? item.headerImage
      : item.landscapeImage ?? item.coverImage ?? item.cover ?? item.image ?? row?.cover_image;
    const source = typeof image === 'string' && https(image) ? new URL(image).hostname : null;
    const art = source && artwork.get(new URL(image).pathname.split('/').at(-1).replace(/\.[^.]+$/, ''));
    const steam = item.steamAppId ?? row?.steam_app_id;
    const issues = [];
    if (!(item.title ?? item.name)?.trim()) issues.push('Missing title');
    if (identity && row && identity !== row.id) issues.push('Canonical UUID differs from D1');
    if (identity && slug && !canonicalSlugs.has(slug)) issues.push('Canonical game URL absent from sitemap');
    if (slug && seen.has(slug)) issues.push('Duplicate slug in captured selection');
    if (slug) seen.add(slug);
    const reason = item.spotlightReason ?? item.trendingReason ?? contract;
    const themeIssue = surface.startsWith('curated:') && row ? editorialExclusion(surface.slice(8), {
      ...row, score: item.score ?? row.score, confidence: item.confidence ?? row.confidence, cover_image: item.coverImage ?? row.cover_image,
    }, today) : null;
    if (themeIssue === 'reviewed thematic mismatch') issues.push(themeIssue);
    if (surface === 'homepage:hero' && artworkRole(image, steam) !== 'promotional source') issues.push('Hero is using an unqualified artwork role');
    if (surface === 'homepage:newReleases' && date && (date > today || Date.parse(today) - Date.parse(date) > 90 * 86_400_000)) {
      issues.push('Outside the homepage 90-day window');
    }
    const url = item.buyUrl ?? item.url ?? (slug && canonicalSlugs.has(slug) ? '/game/' + slug : null);
    if (url && !url.startsWith('/game/') && !https(url)) issues.push('Invalid destination');
    const uncertainty = [
      ...(!row ? ['Canonical edition or provider mapping unverified'] : []),
      ...(!art ? ['Native image dimensions unmeasured'] : []),
      ...(themeIssue && !issues.includes(themeIssue) ? [themeIssue] : []),
      ...(surface.startsWith('curated:') ? ['Thematic suitability requires independent editorial evidence'] : []),
      ...(['deals', 'free', 'subscriptions'].includes(surface) ? ['Live store entitlement and availability require publisher readback'] : []),
    ];
    placements.push({
      surface, position: index + 1, rank: item.rank ?? null, uuid: identity ?? row?.id ?? null, slug: slug ?? null,
      title: item.title ?? item.name, reason, release: { date, timing: item.releaseTiming ?? null, status: item.releaseStatus ?? row?.release_status },
      edition: { steam, rawg: item.rawgId ?? row?.rawg_id, igdb: item.igdbId ?? row?.igdb_id },
      rating: { score: item.score ?? item.verdictScore ?? row?.verdict_score, confidence: item.confidence ?? row?.confidence,
        reviews: item.reviewCount ?? item.ratingsCount ?? row?.review_count, rawgInterest: item.added },
      activity: { players: item.currentPlayers ?? row?.current_players, momentum: item.momentum ?? row?.momentum,
        observedAt: item.playersUpdatedAt ?? row?.players_updated_at },
      artwork: { url: image, source, role: artworkRole(image, steam), ...art },
      destination: url, outcome: issues.length ? 'fail' : uncertainty.length ? 'unverified' : 'pass', issues, uncertainty,
    });
  }
}

for (const item of receipt.receipts.filter(item => item.status === 200 && item.name !== 'sitemap-catalogue')) {
  const { data } = await json(join(input, item.name + '.json'));
  if (item.name === 'homepage') {
    for (const [name, rows] of Object.entries(data)) append('homepage:' + name, rows, name);
  } else if (item.name.startsWith('curated-') && !item.name.startsWith('curated-page-')) {
    append('curated:' + data.slug, data.games, data.description);
  } else if (!item.name.startsWith('curated-page-')) {
    append(item.name, Array.isArray(data) ? data : data?.items ?? data?.games, data?.definition ?? item.name);
  }
}

const routeInventory = [];
async function routes(dir, root = dir) {
  for (const node of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, node.name);
    if (node.isDirectory()) await routes(path, root);
    else if (/^(page\.tsx|route\.ts)$/.test(node.name)) {
      const folder = relative(root, dir).split(sep).filter(part => part && !part.startsWith('('));
      const url = '/' + folder.join('/');
      const source = await readFile(path, 'utf8');
      routeInventory.push({ path: url, file: path.replaceAll(sep, '/'), methods: node.name.startsWith('page') ? ['GET']
        : [...source.matchAll(/export (?:async function|const) (GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)\b/g)].map(match => match[1]),
      boundary: ['admin', 'cron', 'ingest', 'internal'].includes(folder[0] === 'api' ? folder[1] : folder[0])
        ? 'privileged' : /\b(?:library|settings)\b/.test(url) ? 'account' : 'public or request-scoped' });
    }
  }
}
await routes('src/app');

const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE catalogue(slug TEXT PRIMARY KEY, date TEXT, price TEXT, platforms TEXT, genres TEXT)");
const insert = db.prepare('INSERT INTO catalogue VALUES(?,?,?,?,?)');
for (const game of catalogue.values()) if (canonicalSlugs.has(game.slug)) insert.run(
  game.slug, game.release_date, game.monetization, JSON.stringify(game.platforms ?? []),
  JSON.stringify([...(game.genres ?? []), ...(game.tags ?? [])]));
const filter = db.prepare(`SELECT slug FROM catalogue WHERE (? = '' OR EXISTS(SELECT 1 FROM json_each(platforms) WHERE value=?))
  AND (? = '' OR EXISTS(SELECT 1 FROM json_each(genres) WHERE value=?))
  AND (? = '' OR substr(date,1,4)=?) AND (? = '' OR price=?) ORDER BY slug`);
const axes = ['platforms', 'genres', 'year', 'monetization'];
const all = [...catalogue.values()].filter(game => canonicalSlugs.has(game.slug));
const values = [
  [...new Set(all.flatMap(game => game.platforms ?? []))].sort(),
  [...new Set(all.flatMap(game => game.genres ?? []))].sort(),
  [...new Set(all.map(game => game.release_date?.slice(0, 4)).filter(Boolean))].sort(),
  [...new Set(all.map(game => game.monetization).filter(Boolean))].sort(),
];
const cases = new Map();
function scenario(filters) {
  const key = filters.join('|');
  if (cases.has(key)) return;
  const result = filter.all(...filters.flatMap(value => [value, value])).map(row => row.slug);
  const [platform, genre, year, price] = filters;
  const expected = all.filter(game => (!platform || game.platforms?.includes(platform)) &&
    (!genre || game.genres?.includes(genre) || game.tags?.includes(genre)) &&
    (!year || game.release_date?.startsWith(year + '-')) && (!price || game.monetization === price))
    .map(game => game.slug).sort();
  cases.set(key, { filters: Object.fromEntries(axes.map((axis, i) => [axis, filters[i]])), eligible: result.length,
    independentlyMatched: JSON.stringify(result) === JSON.stringify(expected),
    sha256: createHash('sha256').update(result.join('\n')).digest('hex') });
}
scenario(['', '', '', '']);
for (let axis = 0; axis < values.length; axis++) {
  for (const value of values[axis]) {
    const choice = ['', '', '', ''];
    choice[axis] = value;
    scenario(choice);
    for (let other = axis + 1; other < values.length; other++) {
      for (const paired of values[other]) {
        const pair = [...choice];
        pair[other] = paired;
        scenario(pair);
      }
    }
  }
}
for (const platform of ['PC', 'PlayStation 5', 'Android']) for (const genre of ['RPG', 'Indie']) {
  for (const price of ['Paid', 'Free']) scenario([platform, genre, today.slice(0, 4), price]);
}
db.close();
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const summary = {
  catalogueRecords: catalogue.size, eligibleSitemapSlugs: canonicalSlugs.size,
  structuralPasses: review.filter(row => row.outcome === 'pass').length,
  placementRows: placements.length, distinctRoutes: routeInventory.length, filterCases: cases.size,
  filterParityFailures: [...cases.values()].filter(entry => !entry.independentlyMatched).length,
  placementOutcomes: Object.fromEntries(['pass', 'fail', 'unverified'].map(result => [result, placements.filter(row => row.outcome === result).length])),
  missingCaptures: receipt.receipts.filter(item => item.status !== 200),
  sharedProviders: [...providerOwners].filter(([, owners]) => owners.length > 1),
  aliases: Object.entries(GAME_DETAIL_SLUG_REDIRECTS).map(([alias, target]) => ({ alias, target, targetAdmitted: canonicalSlugs.has(target), collision: canonicalSlugs.has(alias) })),
};
await Promise.all([
  writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2)),
  writeFile(join(output, 'routes.json'), JSON.stringify(routeInventory, null, 2)),
  writeFile(join(output, 'catalogue.ndjson'), lines(review)),
  writeFile(join(output, 'placements.ndjson'), lines(placements)),
  writeFile(join(output, 'offline-filter-parity.ndjson'), lines([...cases.values()])),
]);
console.log(JSON.stringify({ ...summary, sharedProviders: summary.sharedProviders.length, aliases: summary.aliases.length }));
