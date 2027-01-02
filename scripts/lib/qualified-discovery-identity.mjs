import {catalogueAgreement} from './catalogue-agreement.mjs';
import { createHash } from "node:crypto";
import { isSoundtrackBundle } from "./essential-discovery.mjs";
import { RawgRequestError, rawgFetchJson } from "./rawg-client.mjs";
import { hasOptionalMaintenanceFetchCapacity } from "./maintenance-provider-budget.mjs";
import { hasSteamAdultOnlyDescriptor, isPublicContentAllowed, isPublicRawgContentAllowed } from "../../src/lib/utils/public-safety.mjs";
import { selectLandscapeArtwork } from "../../src/lib/utils/artwork-policy.mjs";
import { slugify } from "../../src/lib/utils/slug-format.mjs";
import { readQualifiedSteamPortrait } from "./steam-portrait-artwork.mjs";
import { developerSlug } from "../../ops/catalogue/database/catalogue-d1.mjs";
import {sameTitle} from '../../src/lib/utils/provider-title.mjs';
import {companyEvidence,soleApp,fullDateAgreement,isHeld} from './steam-intake-policy.mjs';
import {igdbRoleNames} from '../../src/lib/external/catalogue-credits.mjs';
import { igdbEssentialRecord } from "../../src/lib/external/igdb-record.mjs";
import { metroidRavenousRelease } from "../../src/lib/utils/reviewed-nintendo-release.mjs";

const slugPattern = /^[a-z0-9-]{1,100}$/;
const positiveId = value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const rawgOrigin = "https://api.rawg.io";
const steamOrigin = "https://store.steampowered.com";
export const igdbDiscoveryHero = /^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_(?:1080p|720p|screenshot_huge|screenshot_big|screenshot_med)\/[a-zA-Z0-9_]{1,128}\.jpg$/;
const discoverySlotMs = 6 * 60 * 60_000;
// Steam's own listing confirms this exact edition. RAWG sometimes omits the
// store URL. A conflicting provider mapping still takes precedence as a veto.
const reviewedSteam = new Map([["1018059:rayman-legends-retold", 4084710]]);

function inEarlyAccess(steam) {
  return Array.isArray(steam.genres) && steam.genres.some(genre =>
    String(genre?.id) === '70' || genre?.description === 'Early Access');
}

async function searchSteam(title) {
  const url = new URL("/api/storesearch/", steamOrigin);
  url.search = new URLSearchParams({ term: title, cc: "us", l: "english" });
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(4500) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Steam title search unavailable (HTTP ${response.status})`);
  }
  return response.json();
}

async function readSteam(appId, exactStorefront = false) {
  const url = new URL("/api/appdetails", steamOrigin);
  const filters = "basic,developers,release_date,content_descriptors,genres" + (exactStorefront ? ",publishers,platforms" : "");
  url.search = new URLSearchParams({ appids: String(appId), filters, cc: "us", l: "english" });
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(6500) });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404 || response.status === 410) return null;
    throw new Error(`Steam identity evidence unavailable (HTTP ${response.status})`);
  }
  const payload = (await response.json())[String(appId)];
  return payload?.success ? payload.data : null;
}

function steamIdentity(url) {
  try {
    const link = new URL(url);
    const matches = link.pathname.match(/^\/app\/(\d+)(?:\/|$)/);
    return link.origin === steamOrigin && !link.username && !link.password && matches ? Number(matches[1]) : null;
  } catch {
    return null;
  }
}

// A partial page or broken Steam link cannot establish absence. In
// particular, never search around an unparseable or hidden second AppID.
export function completeSteamLinks(page, rawgId) {
  if (!Array.isArray(page?.results) || page.next !== null || page.previous !== null ||
      page.count !== page.results.length) return null;
  const ids = new Set();
  for (const row of page.results) {
    if (!positiveId(row?.store_id) || (row.game_id != null && row.game_id !== rawgId)) return null;
    const id = steamIdentity(row.url);
    if (row.store_id === 1) {
      if (!positiveId(id)) return null;
      ids.add(id);
    } else if (id != null) return null;
  }
  return ids;
}

const labels = (rows, unwrap = row => row) => (Array.isArray(rows) ? rows : []).map(unwrap)
  .map(row => row?.name).filter(value => typeof value === "string" && value.length <= 160).slice(0, 16);

async function readRawgIdentity(readRawg, path) {
  try {
    return await readRawg(path);
  } catch (error) {
    if (error instanceof RawgRequestError && (error.status === 404 || error.status === 410)) return null;
    throw error;
  }
}

export async function prepareHostedDiscoveryIdentity(sql, candidate, {
  readRawg = path => rawgFetchJson(path, { timeoutMs: 6500, attempts: 1 }),
  readStore = readSteam, hasCapacity = hasOptionalMaintenanceFetchCapacity,
  searchStore = readStore === readSteam ? searchSteam : null,
  readPortrait = readStore === readSteam ? readQualifiedSteamPortrait : async () => null,
  onDeferred = () => {},
} = {}) {
  const defer = reason => { onDeferred(reason); return null; };
  const providerId = candidate.providerId;
  if (!positiveId(providerId)) return defer('invalid-provider-id');
  if (isSoundtrackBundle(candidate)) return defer('soundtrack-bundle');
  if (!hasCapacity(rawgOrigin, 2) || !hasCapacity(steamOrigin, 1)) return defer('provider-budget');
  const [rawg, stores] = await Promise.all([
    readRawgIdentity(readRawg, `/games/${providerId}`), readRawgIdentity(readRawg, `/games/${providerId}/stores`),
  ]);
  if (rawg?.id !== providerId || rawg.slug !== candidate.slug || typeof rawg.name !== "string" ||
      slugify(rawg.name) !== candidate.slug || !isPublicRawgContentAllowed(rawg)) return defer('rawg-identity');
  const steamIds = completeSteamLinks(stores, providerId);
  if (!steamIds) return defer('incomplete-store-evidence');
  const [linkedSteam] = steamIds;
  const reviewed = reviewedSteam.get(`${providerId}:${candidate.slug}`);
  if (steamIds.size > 1 || linkedSteam && reviewed && linkedSteam !== reviewed) return defer('conflicting-steam-link');
  const chartReferral = positiveId(candidate.expectedSteamId) ? candidate.expectedSteamId : undefined;
  // Resolve a missing store link only for dated PC releases. Never search
  // around an ambiguous listing, omitted result page or conflicting referral.
  let steamId = linkedSteam ?? reviewed ?? chartReferral;
  const searched = !steamId && searchStore && candidate.expectedSteamId === undefined &&
    Array.isArray(stores?.results) && !stores.next && !stores.results.some(row => row?.store_id === 1) &&
    !rawg.tba && !candidate.tba && candidate.releaseDate === rawg.released &&
    /^\d{4}-\d{2}-\d{2}$/.test(rawg.released) && Date.parse(rawg.released) <= Date.now() &&
    rawg.name.length <= 160 && labels(rawg.developers).length &&
    labels(rawg.platforms, row => row?.platform).includes("PC");
  if (searched) {
    if (!hasCapacity(steamOrigin, 2)) return defer('provider-budget');
    const result = await searchStore(rawg.name);
    if (!Array.isArray(result?.items) || result.total !== result.items.length) return defer('incomplete-steam-search');
    const matches = result.items.filter(item => typeof item?.name === 'string' && slugify(item.name) === candidate.slug);
    if (matches.length !== 1 || !positiveId(matches[0].id)) return defer('unresolved-steam-search');
    steamId = matches[0].id;
  }
  if (!steamId) return defer('missing-steam-link');
  if (candidate.expectedSteamId !== undefined && candidate.expectedSteamId !== steamId) return defer('conflicting-steam-link');
  const steam = await readStore(steamId, Boolean(searched));
  if (steam?.steam_appid !== steamId || steam.type !== "game" || slugify(steam.name ?? "") !== candidate.slug ||
      hasSteamAdultOnlyDescriptor(steam, steamId)) return defer('steam-identity');
  if (inEarlyAccess(steam)) return defer('steam-early-access');
  if (searched && (steam.release_date?.coming_soon !== false ||
      !/^[A-Za-z]{3} \d{1,2}, \d{4}$/.test(steam.release_date.date) ||
      !Number.isFinite(Date.parse(steam.release_date.date + ' UTC')) ||
      !['windows', 'linux', 'mac'].some(platform => steam.platforms?.[platform] === true) ||
      !Array.isArray(steam.genres) || !steam.genres.length)) {
    return defer('unconfirmed-steam-launch');
  }
  // A Steam chart or search supplies an independent AppID. When RAWG omits a
  // store link, require the same title and developer on the exact Steam app.
  if (!linkedSteam && !reviewed) {
    const steamDevelopers = new Set(labels(steam.developers, name => ({ name })).map(slugify).filter(Boolean));
    if (!labels(rawg.developers).some(name => steamDevelopers.has(slugify(name)))) return defer('developer-evidence');
    if (!Array.isArray(steam.content_descriptors?.ids)) return defer('steam-content-evidence');
  }
  if (candidate.releaseDate && !candidate.tba && typeof steam.release_date?.date === 'string' &&
      /^[A-Za-z]{3}\s+\d{1,2},\s+\d{4}$/.test(steam.release_date.date)) {
    const steamDate = new Date(steam.release_date.date + ' UTC');
    if (Number.isFinite(+steamDate) && steamDate.toISOString().slice(0, 10) !== candidate.releaseDate) {
      return defer('release-date-conflict');
    }
  }
  const cover = await readPortrait(steamId);
  const record = { slug: rawg.slug, title: rawg.name,
    release_date: rawg.tba === true || candidate.tba === true ? null : rawg.released ?? null, rawg_id: providerId,
    steam_app_id: steamId, steam_url: `${steamOrigin}/app/${steamId}/`, igdb_id: null,
    is_free: typeof steam?.is_free === 'boolean' ? steam.is_free : null,
    header_image: selectLandscapeArtwork({ rawg, steam, steamAppId: steamId }) || null,
    ...(cover && { cover_image: cover }),
    developer: labels(rawg.developers).join(", "), publisher: labels(rawg.publishers).join(", "),
    genres: labels(rawg.genres), tags: labels(rawg.tags), platforms: labels(rawg.platforms, row => row?.platform),
    description: typeof rawg.description_raw === "string" ? rawg.description_raw.slice(0, 4000) : "",
  };
  if (!developerSlug(record.developer) || !record.header_image) return defer('incomplete-public-fields');
  const qualified = await prepareIdentityEvidence(sql, candidate, record, rawg, steam, { slugify, isPublicContentAllowed, isPublicRawgContentAllowed });
  return qualified ?? defer('source-identity-or-ownership');
}

// Discovery may enrich a single provider candidate. The proposal is private
// until the catalogue publisher assigns and accepts a canonical identity.
export async function prepareIdentityEvidence(sql, candidate, record, rawg, steam, checks) {
  const { slug, title, providerId, releaseDate, tba } = candidate;
  const { rawg_id, steam_app_id, igdb_id, release_date } = record;
  if (checks.existing || !slugPattern.test(slug) || record.slug !== slug || !positiveId(providerId) ||
      rawg_id !== providerId || rawg.id !== providerId || rawg.slug !== slug || checks.slugify(title) !== slug ||
      !positiveId(steam_app_id) || steam?.steam_appid !== steam_app_id || steam.type !== "game" ||
      hasSteamAdultOnlyDescriptor(steam, steam_app_id) ||
      checks.slugify(steam.name ?? "") !== slug || !checks.isPublicRawgContentAllowed(rawg) ||
      !checks.isPublicContentAllowed(record) ||
      (!tba && releaseDate && release_date !== releaseDate)) return null;

  const mappings = [["rawg", String(rawg_id)], ["steam", String(steam_app_id)]];
  if (positiveId(igdb_id)) mappings.push(["igdb", String(igdb_id)]);
  return sealUnclaimedIdentity(sql, record, mappings);
}

async function sealUnclaimedIdentity(sql, record, mappings) {
  const { slug, rawg_id, steam_app_id, igdb_id } = record;
  const fresh = await sql.begin("read only", async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const [collision] = await tx`
      SELECT EXISTS(SELECT 1 FROM public.games WHERE slug=${slug} OR rawg_id=${rawg_id}
        OR steam_app_id=${steam_app_id} OR igdb_id=${igdb_id})
      OR EXISTS(SELECT 1 FROM catalogue_mutation.slug_owner WHERE slug=${slug})
      OR EXISTS(SELECT 1 FROM public.game_sources g JOIN
        pg_catalog.jsonb_to_recordset(${tx.json(mappings.map(([provider, id]) => ({ provider, id })))}::jsonb)
        m(provider text, id text) ON m.provider=g.source_name AND m.id=g.source_game_id) AS found
    `;
    return collision?.found === false;
  });
  if (!fresh) return null;

  const body = JSON.stringify({ mappings, record });
  if (Buffer.byteLength(body) > 24_000) return null;
  return { state: "qualified-private-proposal", observedAt: new Date().toISOString(),
    digest: createHash("sha256").update(body).digest("hex"), mappings, record };
}

const nintendoOrigin = 'https://www.nintendo.com';
const nintendoProduct = /^https:\/\/www\.nintendo\.com\/us\/store\/products\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
const reviewedNintendoListings = new Map([
  [metroidRavenousRelease.slug, metroidRavenousRelease.url],
]);

function nintendoIdentity(game, now) {
  const data = igdbEssentialRecord(game, now);
  if (!data || !positiveId(data.igdb_id) || !(game.game_type === 0 || game.game_type?.id === 0) ||
      data.steam_app_id !== null || data.platforms.length !== 1 ||
      !['Nintendo Switch', 'Nintendo Switch 2'].includes(data.platforms[0]) ||
      !developerSlug(data.developer) || !data.publisher || !data.release_date ||
      !['upcoming', 'released'].includes(data.release_status) || !igdbDiscoveryHero.test(data.header_image) || !data.cover_image) return null;
  const slug = slugify(data.title);
  return slugPattern.test(slug) && data.title.length <= 160 ? { data, slug } : null;
}

export async function pickNintendoCandidate(sql, games, turn, now = new Date()) {
  const eligible = [];
  for (const game of games) {
    const identity = nintendoIdentity(game, now);
    if (!identity) continue;
    const reviewed = reviewedNintendoListings.get(identity.slug);
    const links = new Set((game.websites ?? []).map(site => site?.url).filter(url => nintendoProduct.test(url ?? '')));
    const [linked] = links;
    if (links.size > 1 || (reviewed && linked && linked !== reviewed)) continue;
    const url = linked ?? reviewed;
    if (url) eligible.push({ game, slug: identity.slug, url, reviewed: Boolean(reviewed) });
  }
  if (!eligible.length) return null;
  const ids = eligible.map(entry => entry.game.id);
  const slugs = eligible.map(entry => entry.slug);
  const known = await sql.begin('read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    return tx`SELECT 'slug' as kind,slug AS key FROM public.games WHERE slug=ANY(${slugs}::text[])
      UNION SELECT 'slug',slug FROM catalogue_mutation.slug_owner WHERE slug=ANY(${slugs}::text[])
      UNION SELECT 'igdb',igdb_id::text FROM public.games WHERE igdb_id=ANY(${ids}::integer[])
      UNION SELECT 'igdb',source_game_id FROM public.game_sources WHERE source_name='igdb' AND source_game_id=ANY(${ids.map(String)}::text[])`;
  });
  const occupied = new Set(known.map(row => row.kind + ':' + row.key));
  const open = eligible.filter(entry => !occupied.has('igdb:' + entry.game.id) && !occupied.has('slug:' + entry.slug))
    .sort((a, b) => a.game.id - b.game.id);
  const rotation = Math.floor(turn / 4);
  return (rotation % 2 === 0 && open.find(entry => entry.reviewed)) || open[Math.floor(rotation / 2) % open.length] || null;
}

export function readNintendoProductEvidence(html, url) {
  if (!nintendoProduct.test(url) || html.length > 1_000_000) return null;
  const props = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const linked = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!props || !linked) return null;
  const page = JSON.parse(props)?.props?.pageProps;
  const item = page?.analytics?.product;
  if (!/^700100\d{8}$/.test(item?.nsuid ?? '') || !/^\d{6,14}$/.test(item?.sku ?? '')) return null;
  const product = page.initialApolloState?.[`Product:{"sku":"${item.sku}"}`];
  const products = JSON.parse(linked)?.['@graph']?.filter(row => Array.isArray(row?.['@type']) &&
    row['@type'].includes('VideoGame') && row['@type'].includes('Product')) ?? [];
  const [schema] = products;
  if (product?.nsuid !== item.nsuid || product.sku !== item.sku || product.name !== item.name ||
      products.length !== 1 || schema.name !== item.name || schema.sku !== item.sku ||
      schema.offers?.url !== new URL(url).pathname || product.isUpgrade !== false ||
      !['Nintendo Switch', 'Nintendo Switch 2'].includes(schema.gamePlatform) ||
      typeof schema.publisher?.name !== 'string' || typeof schema.contentRating !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(product.releaseDate ?? '') ||
      !/^\d+(?:\.\d{2})?$/.test(schema.offers?.price ?? '')) return null;
  return { url, id: item.nsuid, title: item.name, platform: schema.gamePlatform, publisher: schema.publisher.name,
    rating: schema.contentRating, releaseDate: product.releaseDate.slice(0, 10), isFree: Number(schema.offers.price) === 0 };
}

async function fetchNintendoProduct(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(6500) });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/html')) return null;
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > 1_000_000) return null;
    parts.push(part);
  }
  return readNintendoProductEvidence(Buffer.concat(parts).toString('utf8'), url);
}

export async function prepareNintendoDiscoveryIdentity(sql, game, url, {
  readStore = fetchNintendoProduct, hasCapacity = hasOptionalMaintenanceFetchCapacity, now = new Date(),
} = {}) {
  const identity = nintendoIdentity(game, now);
  if (!identity || !nintendoProduct.test(url) || !hasCapacity(nintendoOrigin, 1)) return null;
  const { data: metadata, slug } = identity;
  const store = await readStore(url);
  if (!store || store.url !== url || !/^700100\d{8}$/.test(store.id) || slugify(store.title) !== slug ||
      slugify(store.publisher) !== slugify(metadata.publisher) || store.platform !== metadata.platforms[0] ||
      store.releaseDate !== metadata.release_date || !/^(?:E|E10\+|T|M|Everyone|Everyone 10\+|Teen|Mature 17\+)$/i.test(store.rating)) return null;
  const record = { slug, title: metadata.title, rawg_id: null, igdb_id: metadata.igdb_id, steam_app_id: null, steam_url: null,
    release_date: metadata.release_date, release_status: metadata.release_status, is_free: store.isFree, developer: metadata.developer,
    publisher: metadata.publisher, header_image: metadata.header_image, cover_image: metadata.cover_image, platforms: metadata.platforms,
    description: metadata.description.slice(0, 4000), tags: metadata.tags.slice(0, 16), genres: metadata.genres.slice(0, 16),
    console_store: { provider: 'nintendo', id: store.id, url, releaseDate: store.releaseDate, platform: store.platform } };
  if (!isPublicContentAllowed(record)) return null;
  if (catalogueAgreement(record, game)) return null;
  return sealUnclaimedIdentity(sql, record, [['igdb', String(record.igdb_id)], ['nintendo', store.id]]);
}

// Match each credited company separately using the catalogue's existing legal
// suffix normalization. Never split a company name on commas or cross roles.
export function confirmedRole(game,steam,role) {
  const expected=igdbRoleNames(game,role);
  const names=labels(steam[role+'s'],name=>({name}));
  const official=igdbRoleNames({involved_companies:names.map(name=>({company:{name},[role]:true}))},role);
  return expected.size>0 && [...expected.keys()].every(key=>official.has(key));
}

function igdbStorefrontIdentity(game, now) {
  const metadata = igdbEssentialRecord(game, now);
  if (!metadata || !(game.game_type === 0 || game.game_type?.id === 0)) return null;
  const slug = slugify(metadata.title);
  const stores = new Set((game?.websites ?? []).map(site => steamIdentity(site?.url)).filter(positiveId));
  const [appId] = stores;
  if (game.external_games != null && (!Array.isArray(game.external_games) ||
      game.external_games.some(row => row?.external_game_source?.name === 'Steam' && row.uid !== String(appId)))) return null;
  if (!positiveId(metadata.igdb_id) || !slugPattern.test(slug) || metadata.title.length > 160 ||
      !['upcoming', 'released'].includes(metadata.release_status) || !metadata.release_date || !metadata.platforms.includes('PC') ||
      !developerSlug(metadata.developer) || !metadata.publisher || !igdbDiscoveryHero.test(metadata.header_image) || !metadata.cover_image ||
      stores.size !== 1 || metadata.steam_app_id !== appId) return null;
  return { metadata, slug, appId };
}

// IGDB supplies the edition and its storefront link. Steam must independently
// confirm that exact app before the private proposal enters the publish queue.
export async function prepareIgdbStorefrontIdentity(sql, game, {
  pool, onEvidence=()=>{}, additionalStoreCheck,
  readStore = readSteam, hasCapacity = hasOptionalMaintenanceFetchCapacity, now = new Date(), onDeferred = () => {},
} = {}) {
  const defer = reason => { onDeferred(reason); return null; };
  const identity = igdbStorefrontIdentity(game, now);
  if (!identity) {
    const m=igdbEssentialRecord(game,now);
    if(m && !m.developer) return defer('no-credited-developer');
    if(m && !m.publisher) return defer('no-credited-publisher');
    if(m && !m.release_date) return defer('no-exact-release-day');
    return defer('igdb-identity');
  }
  const { metadata, slug, appId } = identity;
  if(pool && (isHeld(game.id,appId) || game.version_parent || game.parent_game || !soleApp(pool,game.id,appId)))
    return defer('held-edition-or-shared-app');
  if (!hasCapacity(steamOrigin, 1)) return defer('provider-budget');
  const steam = await readStore(appId, true);
  if (steam?.steam_appid !== appId || steam.type !== 'game' || steam.platforms?.windows !== true ||
      (pool ? steam.fullgame?.appid || !sameTitle(game.name,steam.name) : slugify(steam.name ?? '') !== slug) ||
      !Array.isArray(steam.content_descriptors?.ids) ||
      hasSteamAdultOnlyDescriptor(steam, appId)) return defer('steam-identity');
  if (inEarlyAccess(steam)) return defer('steam-early-access');
  if(additionalStoreCheck && additionalStoreCheck(game,steam)!==true)return defer('expansion-store-drift');
  const release = steam.release_date;
  const steamDay = /^[A-Za-z]{3}\s+\d{1,2},\s+\d{4}$/.test(release?.date ?? '') ? new Date(release.date + ' UTC') : null;
  const steamDate=steamDay && Number.isFinite(+steamDay)?steamDay.toISOString().slice(0,10):null;
  const released=Boolean(pool) && metadata.release_status==='released';
  const companies=companyEvidence(game,steam);
  if(pool) onEvidence({igdbDate:metadata.release_date,steamDate,dateSource:'igdb',companies});
  if(released ? !companies.matched : !confirmedRole(game,steam,'developer') || !confirmedRole(game,steam,'publisher'))
    return defer('company-evidence');
  if(!steamDate || steamDay.getUTCDate()!==Number(release.date.split(/\s+/)[1].replace(',','')) ||
      release.coming_soon !== (metadata.release_status==='upcoming') ||
      (released ? !fullDateAgreement(game,metadata,steamDay,now) : steamDate!==metadata.release_date))
    return defer('release-date-conflict');
  const record = { slug, title: metadata.title, rawg_id: null, igdb_id: metadata.igdb_id, steam_app_id: appId,
    steam_url: metadata.steam_url, release_date: metadata.release_date, release_status: metadata.release_status,
    is_free: typeof steam.is_free === 'boolean' ? steam.is_free : null, developer: metadata.developer,
    publisher: metadata.publisher, header_image: metadata.header_image, cover_image: metadata.cover_image,
    description: metadata.description.slice(0, 4000), tags: metadata.tags.slice(0, 16),
    genres: metadata.genres.slice(0, 16), platforms: metadata.platforms };
  if (catalogueAgreement(record,game)) return defer('catalogue-identity-mismatch');
  if (!isPublicContentAllowed(record)) return defer('public-eligibility');
  const mappings = [['igdb', String(record.igdb_id)], ['steam', String(appId)]];
  return (await sealUnclaimedIdentity(sql, record, mappings)) ?? defer('source-identity-or-ownership');
}

// These pairs are lookup hints only. Never reuse a local proposal or its freshness.
// Reserve one of the two daily slots for eight days, keeping the rolling sweep intact.
const calendarReview = new Map([
  [414347, [4943150, 'kaperfahrt', '2026-12-01']],
  [419732, [1600110, 'void-skirmisher', '2026-12-02']],
  [329383, [3465440, 'citadrill', '2026-12-03']],
  [380373, [4050260, 'kings-haven', '2026-12-04']],
  [289433, [2716830, 'dont-fret', '2026-12-08']],
  [399414, [4150720, 'drunken-goddess-reflux', '2026-12-08']],
  [431376, [4247170, 'we-need-more-nails', '2026-12-09']],
  [436558, [5711280, 'vampire-party', '2026-12-18']],
]);
export function calendarReviewSlot(scheduledAt, now) {
  const turn = Math.floor(scheduledAt / 21600000);
  const day = Math.floor((scheduledAt - Date.parse('2026-12-23T00:00:00Z')) / 86400000);
  if (day < 0 || day >= calendarReview.size || turn % 4 !== 1 || Math.floor(now / 21600000) !== turn) return null;
  return { ids: [...calendarReview.keys()], day };
}

export async function pickIgdbStorefrontCandidate(sql, games, turn, now = new Date(), review = null, retry = null) {
  const eligible = new Map();
  for (const game of games) {
    if (eligible.has(game.id)) return null;
    const identity = igdbStorefrontIdentity(game, now);
    if (identity) eligible.set(game.id, { game, ...identity });
  }
  if (!eligible.size) return null;
  const cohort = [...eligible.values()];
  const duplicates = new Set();
  const seen = new Set();
  for (const { appId } of cohort) {
    if (seen.has(appId)) duplicates.add(appId);
    seen.add(appId);
  }
  const igdbIds = [...eligible.keys()];
  const appIds = [...new Set(cohort.map(row => row.appId))];
  const slugs = [...new Set(cohort.map(row => row.slug))];
  const known = await sql.begin('read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    return tx`SELECT 'igdb' AS provider,igdb_id::text AS identity FROM public.games WHERE igdb_id=ANY(${igdbIds}::integer[])
      UNION SELECT 'steam',steam_app_id::text FROM public.games WHERE steam_app_id=ANY(${appIds}::bigint[])
      UNION SELECT source_name,source_game_id FROM public.game_sources
      WHERE (source_name='igdb' AND source_game_id=ANY(${igdbIds.map(String)}::text[]))
        OR (source_name='steam' AND source_game_id=ANY(${appIds.map(String)}::text[]))
      UNION SELECT 'slug',slug FROM public.games WHERE slug=ANY(${slugs}::text[])
      UNION SELECT 'slug',slug FROM catalogue_mutation.slug_owner WHERE slug=ANY(${slugs}::text[])`;
  });
  const claimed = new Set(known.map(row => row.provider + ':' + row.identity));
  const pending = cohort.filter(row => !duplicates.has(row.appId) && !claimed.has('igdb:' + row.game.id) && !claimed.has('steam:' + row.appId) &&
    !claimed.has('slug:' + row.slug)).sort((a, b) => a.game.id - b.game.id);
  if (review) {
    const rotated = review.ids.slice(review.day).concat(review.ids.slice(0, review.day));
    pending.sort((a, b) => rotated.indexOf(a.game.id) - rotated.indexOf(b.game.id));
    return pending.find(({ game, appId, slug, metadata }) => {
      const expected = calendarReview.get(game.id);
      return expected && appId === expected[0] && slug === expected[1] &&
        metadata.release_date === expected[2] && metadata.release_status === 'released';
    })?.game ?? null;
  }
  if (retry) {
    const exact = pending.find(row => String(row.game.id)===retry.igdb && String(row.appId)===retry.steam &&
      row.slug===retry.slug && row.metadata.release_status==='released');
    if (exact) return exact.game;
    // Never feed a changed or newly claimed hint through the normal fallback.
    const rest=pending.filter(row=>String(row.game.id)!==retry.igdb && String(row.appId)!==retry.steam && row.slug!==retry.slug);
    return rest[Math.floor(turn / 2) % rest.length]?.game ?? null;
  }
  return pending[Math.floor(turn / 2) % pending.length]?.game ?? null;
}

export function pickNewIdentityCandidate(proposal, prioritySlug, now = Date.now()) {
  if (proposal?.state !== "awaiting-identity-review" || !Array.isArray(proposal.candidates)) return null;
  const observedAt = new Date(proposal.sourceFetchedAt).valueOf();
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 15 * 60_000) return null;
  const eligible = proposal.candidates.filter(validCandidate);
  if (!eligible.length) return null;
  // The scheduler can verify one Steam identity per six-hour slot. Rotate
  // the current cohort so a repeat rejection cannot block every other entry.
  const slot = Math.floor(observedAt / discoverySlotMs);
  if (Number.isSafeInteger(proposal.qualificationTurn) && proposal.qualificationTurn >= 0) {
    return eligible.find(candidate => candidate.slug === prioritySlug) ?? eligible[0];
  }
  const supplemental = eligible.filter(candidate => candidate.supplemental === true);
  const cohort = supplemental.length ? supplemental : eligible;
  return eligible.find(candidate => candidate.slug === prioritySlug) ?? cohort[slot % cohort.length];
}

function validCandidate(candidate) {
  return !isSoundtrackBundle(candidate) && typeof candidate?.slug === "string" && slugPattern.test(candidate.slug) && typeof candidate.title === "string" &&
    candidate.title.length > 0 && candidate.title.length <= 160 && positiveId(candidate.providerId);
}

// A priority game can move out of Upcoming at midnight UTC before the next slot.
// Reuse only its recent proposal identity. Provider payload and ownership are
// fetched again by the same bounded qualification checks.
export async function readRecentDiscoveryCandidate(sql, slug) {
  if (!slugPattern.test(slug ?? "")) return null;
  return sql.begin("read only", async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const [row] = await tx`
      WITH recent AS MATERIALIZED (
        SELECT metadata,started_at FROM public.scheduler_runs
        WHERE job_name='refresh-upcoming-snapshot' AND started_at >= statement_timestamp() - interval '24 hours'
        ORDER BY started_at DESC LIMIT 6
      )
      SELECT candidate,started_at FROM recent
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(metadata#>'{discovery_proposal,candidates}','[]'::jsonb)) AS c(candidate)
      WHERE metadata->>'proposal_status'='persisted' AND candidate->>'slug'=${slug}
        AND NOT EXISTS (SELECT 1 FROM public.games g WHERE g.slug=candidate->>'slug')
        AND NOT EXISTS (SELECT 1 FROM catalogue_mutation.slug_owner owner WHERE owner.slug=candidate->>'slug')
      ORDER BY started_at DESC LIMIT 1
    `;
    return row?.candidate?.slug === slug && validCandidate(row.candidate) ? row.candidate : null;
  });
}
