import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isPremiumHeroArtwork, isSteamPortraitArtwork } from '../src/lib/utils/artwork-policy.mjs';
import { editorialExclusion, hasEditorialContract } from '../src/lib/utils/editorial-eligibility.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../src/lib/utils/game-slug-redirects.mjs';
import { isLegacySharedSteamListing } from '../src/lib/utils/steam-identity.mjs';

const [input, snapshot, output, evidencePath] = process.argv.slice(2);
if (!input || !snapshot || !output) throw new Error('Supply a surface capture, projected D1 snapshot, and output directory.');
await mkdir(output, { recursive: true });
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const providerEvidence = evidencePath ? await json(evidencePath) : {};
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
function artworkKey(value) {
  const url = new URL(value);
  const path = url.pathname.replace(/\/t_[a-z0-9_]+\//i, '/').replace(/\.[^.]+$/, '');
  return url.hostname + path;
}
try {
  for (const item of await json(join(input, '..', 'art-sources', 'sizes.json'))) {
    if (item.width && item.height) artwork.set(artworkKey(item.url),
      { nativeWidth: item.width, nativeHeight: item.height });
  }
} catch { /* Native dimensions are optional evidence. */ }

const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const today = receipt.date;
const dayMs = 86_400_000;
const normalizeTitle = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const normalizeCompany = value => normalizeTitle(value).replace(/(?:inc|ltd|llc|limited|entertainment|studios?)$/, '');
const result = (outcome, reason) => ({ outcome, reason });
const missing = reason => result('unverified', reason);
const gate = (passed, reason) => result(passed ? 'pass' : 'fail', reason);

function eligibilityFor(surface, item, row, date) {
  if (surface.startsWith('curated:')) {
    const curated = surface.slice(8);
    if (!row || !hasEditorialContract(curated)) return missing('Editorial purpose or source fields are unavailable');
    const reason = editorialExclusion(curated, { ...row, cover_image: item.coverImage ?? row.cover_image }, today);
    if (!reason) return gate(true, 'Captured metadata satisfies the managed-list contract');
    if (reason === 'reviewed thematic mismatch' || reason === 'supplemental content or software' || reason.includes('release window')) return gate(false, reason);
    return missing(reason + '; capture omits some editorial and provenance fields');
  }
  if (surface === 'homepage:hero') return row ? gate(!row.is_provisional || item.spotlightReason === 'Early Access', 'Canonical hero identity and lifecycle') : missing('No canonical catalogue record');
  if (surface === 'homepage:newReleases') {
    const age = Math.floor((Date.parse(today) - Date.parse(date)) / dayMs);
    return Number.isFinite(age) ? gate(age >= 0 && age <= 90 && !row?.is_provisional, 'Released within 90 days') : missing('Release evidence missing');
  }
  if (surface === 'activity-popular' || surface === 'browse-trending' || surface === 'activity-past') {
    const age = Date.parse(receipt.capturedAt ?? today) - Date.parse(item.playersUpdatedAt ?? row?.players_updated_at);
    if (!Number.isFinite(age) || age < 0) return missing('Comparable activity timestamp missing');
    if (surface === 'activity-popular') return gate((item.currentPlayers ?? row?.current_players) > 0, 'Verified observation and positive player count in the capture');
    return typeof item.momentum === 'number' ? gate(item.momentum > 0, 'Positive growth evidence present') : missing('Raw growth evidence missing');
  }
  if (surface === 'free') {
    const appId = Number(item.url?.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)\//)?.[1]);
    const proof = providerEvidence['steam:' + appId]?.data;
    return proof?.steam_appid === appId && proof.type === 'game' ? gate(proof.is_free === true, 'Exact Steam storefront evidence') : missing('Same-identity current base-game entitlement unavailable');
  }
  if (surface === 'deals') return item.price != null && item.originalPrice > item.price && item.currency
    ? gate(true, 'Comparable prices in captured feed') : missing('No matched price pair; store listing only');
  if (surface === 'explore-anticipated' || surface === 'browse-upcoming') {
    if (item.earlyAccess || item.tba || (!date && item.releaseTiming)) return gate(true, 'Upcoming or future milestone represented separately');
    return date ? gate(date.slice(0, 10) >= today, 'Release is on or after the capture date') : missing('Release window missing');
  }
  if (surface === 'browse-newest' || surface === 'explore-recent') {
    return date && date.slice(0, 10) <= today && !row?.is_provisional ? gate(true, 'Captured date and release flags are compatible') : missing('Release evidence needs confirmation');
  }
  return missing('Capture does not contain the full eligibility inputs');
}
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
    const art = source && artwork.get(artworkKey(image));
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
    const published = providerEvidence['steam:' + steam]?.data;
    const exactProvider = row && published && published.steam_appid === steam &&
      normalizeTitle(published.name) === normalizeTitle(row.title) && published.developers?.some(name =>
        normalizeCompany(name) && normalizeCompany(name) === normalizeCompany(row.developer));
    const steamDay = published?.release?.date && /^\w{3} \d{1,2}, \d{4}$/.test(published.release.date)
      ? Date.parse(published.release.date + ' UTC') : NaN;
    const identityIssue = identity && row && identity !== row.id;
    const priorItem = index > 0 ? records[index - 1].game ?? records[index - 1] : null;
    let ranking = missing('Independent comparison of ordering inputs unavailable');
    if (surface === 'activity-popular' && Number.isFinite(item.currentPlayers)) {
      ranking = gate(!priorItem || Number.isFinite(priorItem.currentPlayers) && priorItem.currentPlayers >= item.currentPlayers, 'Descending captured player count');
    } else if (surface.startsWith('explore-all-time') && Number.isInteger(item.rank)) {
      ranking = gate(!priorItem || Number.isInteger(priorItem.rank) && priorItem.rank < item.rank, 'Absolute ranks increase within this page');
    }
    const dimensions = {
      structural: gate(!issues.some(issue => ['Missing title', 'Canonical game URL absent from sitemap', 'Duplicate slug in captured selection', 'Invalid destination'].includes(issue)), 'Record shape, destination, and within-selection uniqueness'),
      identity: identityIssue ? gate(false, 'Captured UUID differs from D1')
        : row && isLegacySharedSteamListing(row.slug, steam) ? gate(false, 'Steam app is shared with another identity; current provider evidence is fenced')
          : exactProvider ? gate(true, 'Exact Steam title, app ID and developer independently matched')
            : missing(row ? 'Catalogue match only; provider edition not independently established' : 'No matched catalogue row'),
      eligibility: eligibilityFor(surface, item, row, date),
      ranking,
      artwork: surface === 'homepage:hero' && artworkRole(image, steam) !== 'promotional source' ? gate(false, 'Hero source does not meet promotional role')
        : art ? gate(art.nativeWidth > 0 && art.nativeHeight > 0, 'Native dimensions measured for this exact asset') : missing('Native asset dimensions unavailable'),
      factual: exactProvider && date && Number.isFinite(steamDay) &&
        new Date(steamDay).toISOString().slice(0, 10) === date.slice(0, 10)
        ? gate(true, 'Exact Steam title and released date agree for this edition') : missing('Independent source confirmation is incomplete for this placement'),
    };
    placements.push({
      surface, position: index + 1, rank: item.rank ?? null, uuid: identity ?? row?.id ?? null, slug: slug ?? null,
      title: item.title ?? item.name, reason, release: { date, timing: item.releaseTiming ?? null, status: item.releaseStatus ?? row?.release_status },
      edition: { steam, rawg: item.rawgId ?? row?.rawg_id, igdb: item.igdbId ?? row?.igdb_id },
      rating: { score: item.score ?? item.verdictScore ?? row?.verdict_score, confidence: item.confidence ?? row?.confidence,
        reviews: item.reviewCount ?? item.ratingsCount ?? row?.review_count, rawgInterest: item.added },
      activity: { players: item.currentPlayers ?? row?.current_players, momentum: item.momentum ?? row?.momentum,
        observedAt: item.playersUpdatedAt ?? row?.players_updated_at },
      artwork: { url: image, source, role: artworkRole(image, steam), ...art },
      destination: url, dimensions, issues, uncertainty,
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
const sharedProviders = [...providerOwners].filter(([, owners]) => owners.length > 1);
const identityGroups = sharedProviders.map(([provider, slugs]) => {
  const [kind, id] = provider.split(':');
  const owners = slugs.map(slug => catalogue.get(slug));
  const proof = kind === 'steam_app_id' ? providerEvidence['steam:' + id] : null;
  const titles = owners.map(row => normalizeTitle(row.title));
  const developers = owners.map(row => normalizeCompany(row.developer));
  const sameTitle = titles.every(title => title === titles[0]);
  const sameDeveloper = developers[0] && developers.every(developer => developer === developers[0]);
  const stores = [...new Set(owners.map(row => row.steam_app_id).filter(Boolean))];
  const fenced = owners.filter(row => isLegacySharedSteamListing(row.slug, row.steam_app_id) && kind === 'steam_app_id');
  let status = 'needs-provider-evidence';
  if (fenced.length) status = 'confirmed-shared-app-quarantine';
  else if (!sameDeveloper && !sameTitle && stores.length > 1) status = 'conflicting-title-and-studio';
  else if (sameTitle && sameDeveloper) status = 'likely-title-variant';
  else if (sameDeveloper || titles.some((title, i) => titles.some((other, j) => j !== i && title.startsWith(other)))) {
    status = 'related-editions-need-confirmation';
  }
  return { provider, status, owners: owners.map(({ slug, title, developer, publisher, release_date, steam_app_id }) =>
    ({ slug, title, developer, publisher, release_date, steam_app_id })),
    fenced: fenced.map(row => row.slug),
    storefront: proof?.data?.steam_appid === Number(id) ? { url: proof.url, title: proof.data.name, release: proof.data.release?.date } : null };
});
const summary = {
  catalogueRecords: catalogue.size, eligibleSitemapSlugs: canonicalSlugs.size,
  structuralPasses: review.filter(row => row.outcome === 'pass').length,
  placementRows: placements.length, distinctRoutes: routeInventory.length, filterCases: cases.size,
  filterParityFailures: [...cases.values()].filter(entry => !entry.independentlyMatched).length,
  placementOutcomes: Object.fromEntries(Object.keys(placements[0]?.dimensions ?? {}).map(axis => [axis,
    Object.fromEntries(['pass', 'fail', 'unverified'].map(outcome => [outcome, placements.filter(row => row.dimensions[axis].outcome === outcome).length]))])),
  missingCaptures: receipt.receipts.filter(item => item.status !== 200),
  sharedProviders,
  identityGroupOutcomes: Object.fromEntries([...new Set(identityGroups.map(row => row.status))]
    .map(status => [status, identityGroups.filter(row => row.status === status).length])),
  aliases: Object.entries(GAME_DETAIL_SLUG_REDIRECTS).map(([alias, target]) => ({ alias, target, targetAdmitted: canonicalSlugs.has(target), collision: canonicalSlugs.has(alias) })),
};
await Promise.all([
  writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2)),
  writeFile(join(output, 'routes.json'), JSON.stringify(routeInventory, null, 2)),
  writeFile(join(output, 'catalogue.ndjson'), lines(review)),
  writeFile(join(output, 'placements.ndjson'), lines(placements)),
  writeFile(join(output, 'provider-identities.ndjson'), lines(identityGroups)),
  writeFile(join(output, 'offline-filter-parity.ndjson'), lines([...cases.values()])),
]);
console.log(JSON.stringify({ ...summary, sharedProviders: summary.sharedProviders.length, aliases: summary.aliases.length }));
