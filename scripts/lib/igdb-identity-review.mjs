// Evidence only. Inject an authenticated, read-only IGDB client with its own
// account budget and timeout. No DB handle, scheduling, claims or score writes.
import { setTimeout as wait } from 'node:timers/promises';

const validId = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const chunkSize = 100;
const maxRequests = 12;
const gameFields = [
  'name', 'alternative_names.name', 'slug', 'updated_at', 'first_release_date', 'game_type', 'parent_game',
  'version_parent', 'platforms.name', 'cover.image_id', 'involved_companies.developer',
  'involved_companies.company.name', 'external_games.uid', 'external_games.external_game_source',
  'release_dates.date', 'release_dates.date_format.format', 'release_dates.platform',
].join(',');

function checkedIds(ids, max) {
  if (!Array.isArray(ids) || ids.length > max || !ids.every(validId))
    throw Error('Invalid identity review scope');
  return [...new Set(ids)].sort((a,b) => a-b);
}

// Callers must restrict the requested IDs to eligible public catalogue
// evidence first. An absent or saturated response can never establish
// ownership. No retries here.
export async function readIgdbIdentities(query, { steamIds, igdbIds, resolveSteamIds, budget }) {
  const apps = checkedIds(steamIds, 600);
  const direct = checkedIds(igdbIds, 500);
  const resolve = checkedIds(resolveSteamIds, 500);
  const minRequests = (apps.length ? 1 : 0) + Math.ceil(apps.length / chunkSize) +
    Math.ceil((direct.length + resolve.length) / chunkSize);
  if (!Number.isInteger(budget) || budget < minRequests || budget > maxRequests ||
      !minRequests || resolve.some(id => !apps.includes(id)))
    throw Error('Invalid identity review budget or scope');

  const reads = [];
  async function read(endpoint, body, scope, limit) {
    if (reads.length >= budget) throw Error('IGDB review budget exhausted');
    if (reads.length) await wait(550);
    const rows = await query(endpoint, body);
    if (!Array.isArray(rows) || rows.length > limit || rows.some(row => !validId(row?.id)) ||
        new Set(rows.map(row => row.id)).size !== rows.length)
      throw Error('Invalid IGDB review result');
    const receipt = { endpoint, scope, observedAt: new Date().toISOString(), count: rows.length };
    reads.push(receipt);
    return rows;
  }

  let steamSource = null;
  const links = [], games = [];
  if (apps.length) {
    const source = await read('external_game_sources','fields name; where name = "Steam"; limit 2;', ['Steam'], 2);
    if (source.length !== 1 || source[0].name !== 'Steam') throw Error('Ambiguous IGDB Steam source');
    steamSource = source[0].id;
    for (let i = 0; i < apps.length; i += chunkSize) {
      const scope = apps.slice(i,i+chunkSize).map(String);
      const rows = await read('external_games',
        'fields uid,game,external_game_source,updated_at; where external_game_source = '+steamSource+
          ' & uid = ('+scope.map(id => '"'+id+'"').join(',')+'); limit 500;', scope, 500);
      if (rows.length === 500 || rows.some(row => !scope.includes(row.uid) ||
          row.external_game_source !== steamSource || !validId(row.game)))
        throw Error('Incomplete or mismatched IGDB external links');
      links.push(...rows);
    }
  }
  // A many-to-one or one-to-many binding stays ambiguous even if one game
  // happens to have an exact title. Do not expand it into unbudgeted reads.
  const targets = new Set(direct);
  for (const app of resolve) {
    const rows = links.filter(link => link.uid === String(app));
    if (rows.length === 1) targets.add(rows[0].game);
  }
  const ids = [...targets].sort((a,b) => a-b);
  for (let i = 0; i < ids.length; i += chunkSize) {
    const scope = ids.slice(i,i+chunkSize);
    const rows = await read('games','fields '+gameFields+'; where id = ('+scope.join(',')+
      '); limit '+scope.length+';', scope, scope.length);
    if (rows.some(row => !scope.includes(row.id) ||
      ['alternative_names','platforms','involved_companies','release_dates','external_games'].some(field =>
        row[field] != null && (!Array.isArray(row[field]) || row[field].some(item => !item || typeof item !== 'object')))))
      throw Error('Mismatched IGDB game detail');
    games.push(...rows);
  }
  return { steamSource, reads, links, games };
}

const canonical = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
const utcDay = value => Number.isSafeInteger(value) && value > 0 && value < 253402300800
  ? new Date(value*1000).toISOString().slice(0,10) : null;

// A game timestamp, an ownership record and a provider payload answer
// different questions. Never promote a claim-sync time to a fresh read.
export function catalogueSourceProvenance(game, claims) {
  const keys = { rawg: game.rawg_id, igdb: game.igdb_id, steam: game.steam_app_id };
  const sources = [];
  for (const claim of claims) {
    const key = claim.source_name;
    if (!Object.hasOwn(keys,key) || !game.id || claim.game_id !== game.id) continue;
    const payload = claim.raw_data;
    const snapshotId = key === 'steam' ? payload?.steam_appid : payload?.id;
    const exactStoredKey = validId(keys[key]) && String(keys[key]) === claim.source_game_id;
    const snapshotMatchesClaim = snapshotId == null ? null :
      validId(snapshotId) && String(snapshotId) === claim.source_game_id;
    sources.push({ provider:key, externalId:claim.source_game_id, exactStoredKey,
      claimedAt:claim.created_at ?? null, syncedAt:claim.last_synced_at ?? null,
      hasSnapshot:payload != null, snapshotMatchesClaim });
  }
  return { catalogueVersion:game.updated_at ?? null, lastEnrichedAt:game.last_enriched_at ?? null, sources };
}

// Conservative triage only. Even a corroborated row needs fresh independent
// store evidence, a new ownership check and separate authorization.
export function assessIgdbIdentity(game, evidence) {
  if (game.is_adult !== false || game.withdrawn !== false || game.policyHold !== false)
    return { status: 'safety-hold' };
  const { links, games, steamSource, reads } = evidence;
  const app = game.steam_app_id;
  const linkRead = reads.find(r => r.endpoint === 'external_games' && r.scope.includes(String(app)));
  const matches = links.filter(row => row.uid === String(app));
  const result = { steamAppId: app ?? null, igdbId: game.igdb_id ?? null,
    steamSource, linkObservedAt: linkRead?.observedAt ?? null,
    externalIds: matches.map(row => row.id), candidateIds: matches.map(row => row.game) };
  const end = status => ({ ...result, status });
  if (!validId(app)) return end('no-steam-id');
  if (!validId(steamSource) || !linkRead) return end('unobserved');
  if (!matches.length) return end('no-external-link');
  if (matches.length !== 1 || matches[0].external_game_source !== steamSource ||
      !validId(matches[0].game)) return end('ambiguous-external-link');

  const id = matches[0].game;
  result.linkUpdatedAt = matches[0].updated_at ?? null;
  if (game.igdb_id != null && game.igdb_id !== id) return end('stored-id-conflict');
  if (links.some(row => row.game === id && row.uid !== String(app))) return end('shared-target');
  const read = reads.find(r => r.endpoint === 'games' && r.scope.includes(id));
  if (!read) return end('detail-unobserved');
  result.detailObservedAt = read.observedAt;
  const candidates = games.filter(row => row.id === id);
  if (candidates.length !== 1) return end('detail-unavailable');
  const detail = candidates[0];
  result.detailUpdatedAt = detail.updated_at ?? null;
  result.gameType = detail.game_type ?? null;
  if (!Number.isInteger(detail.game_type)) return end('unknown-type');
  if (detail.game_type !== 0 || detail.parent_game != null || detail.version_parent != null)
    return end('separate-product');
  const reverse = detail.external_games?.filter(row => row.external_game_source === steamSource) ?? [];
  if (reverse.length !== 1 || reverse[0].uid !== String(app) || reverse[0].id !== matches[0].id)
    return end('reverse-link-conflict');
  const exactDay = utcDay(detail.first_release_date);
  const checks = {
    title: Boolean(canonical(game.title)) && canonical(game.title) === canonical(detail.name),
    developer: Boolean(canonical(game.developer)) && !!detail.involved_companies?.some(row =>
      row.developer === true && canonical(row.company?.name) === canonical(game.developer)),
    pc: Array.isArray(game.platforms) && game.platforms.includes('PC') && !!detail.platforms?.some(row =>
      row.id === 6 && row.name === 'PC (Microsoft Windows)'),
    cover: !!detail.cover?.image_id,
    firstRelease: !!exactDay && game.release_date === exactDay,
    precisePcRelease: !!exactDay && !!detail.release_dates?.some(row => row.platform === 6 &&
      row.date_format?.format === 'YYYYMMDD' && utcDay(row.date) === exactDay)
  };
  // Alias agreement is useful to an operator but cannot promote an edition.
  result.aliasMatch = !checks.title && !!canonical(game.title) &&
    !!detail.alternative_names?.some(row => canonical(row.name) === canonical(game.title));
  result.checks = checks;
  return end(Object.values(checks).every(Boolean) ? 'corroborated-for-review' : 'metadata-review');
}
