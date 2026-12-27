// Read-only follow-up for paired IGDB/Steam admissions. No mutation handle,
// job dispatch, API key or implicit network client. The operator supplies
// independently metered reads and retains the resulting attempt receipts.
import { createHash } from 'node:crypto';
import { buildSteamReviewsUrl } from '../../src/lib/external/steam-reviews-api.mjs';
import { parseSteamReviewSummary } from '../../src/lib/external/steam-review-summary.mjs';
import { completeSteamLinks } from './qualified-discovery-identity.mjs';
import { isPublicRawgContentAllowed } from '../../src/lib/utils/public-safety.mjs';

const valid = id => Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
const norm = s => typeof s === 'string' ? s.normalize('NFKC').trim().toLowerCase() : '';
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day = 86400000;

// Index the complete inventory, including withheld and non-base siblings.
// No provider should receive titles from rows excluded by the caller.
export function identityIndex(games, claims) {
  const owners = new Map(), byGame = new Map(), revisions = new Map();
  function add(key, id) {
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(id);
  }
  for (const g of games) {
    if (!g.id || revisions.has(g.id)) throw Error('Incomplete or duplicate game identity');
    revisions.set(g.id, digest(g));
    if (g.rawg_id != null) add('rawg:'+g.rawg_id,g.id);
    if (g.igdb_id != null) add('igdb:'+g.igdb_id,g.id);
    if (g.steam_app_id != null) add('steam:'+g.steam_app_id,g.id);
  }
  for (const c of claims) {
    if (!['steam','igdb','rawg'].includes(c.source_name)) continue;
    if (!revisions.has(c.game_id)) throw Error('Claim outside catalogue snapshot');
    const key = c.source_name+':'+c.source_game_id;
    add(key,c.game_id);
    if (!byGame.has(c.game_id)) byGame.set(c.game_id,[]);
    byGame.get(c.game_id).push(key);
  }
  return {
    rawgTaken: id => owners.has('rawg:'+id),
    paired(g) {
      const keys = byGame.get(g.id) ?? [];
      return revisions.get(g.id) === digest(g) && g.rawg_id === null &&
        valid(g.steam_app_id) && valid(g.igdb_id) && keys.length === 2 &&
        ['steam:'+g.steam_app_id,'igdb:'+g.igdb_id].every(k =>
          keys.includes(k) && owners.get(k)?.size === 1);
    }
  };
}

function eligible(g, index, now) {
  return g.withdrawn === false && g.policyHold === false && g.is_adult === false &&
    g.baseConfirmed === true && g.release_status === 'released' &&
    /^\d{4}-\d{2}-\d{2}$/.test(g.release_date) && Date.parse(g.release_date) <= now &&
    new Date(g.release_date).toISOString().slice(0,10) === g.release_date &&
    Array.isArray(g.platforms) && g.platforms.includes('PC') &&
    norm(g.title) && g.title.length <= 160 && norm(g.developer) &&
    Number.isFinite(Date.parse(g.updated_at)) && index.paired(g);
}

const delays = new Map([['snapshot-changed',1],['provider-failure',1],['no-match',14],['no-store-link',14],
  ['detail-unavailable',7],['incomplete-response',7]]);

// Oldest due first. Changed evidence starts a new review. A completed
// proposal, competing edition or ownership dispute needs human review.
export function reviewQueue(games, index, receipts, now) {
  if (!Number.isSafeInteger(now)) throw Error('Missing review clock');
  const latest = new Map();
  for (const r of receipts) {
    if (!r.id || !r.version || !Number.isSafeInteger(r.at) || r.at > now)
      throw Error('Invalid review history');
    if ((latest.get(r.id)?.at ?? -1) <= r.at) latest.set(r.id,r);
  }
  const queue = [];
  for (const game of games) {
    if (!eligible(game,index,now)) continue;
    const last = latest.get(game.id);
    // Player activity and unrelated edits change updated_at frequently.
    // Bind backoff to identity evidence, not these unrelated timestamps.
    const version = digest([game.id,game.title,game.developer,game.release_date,
      game.igdb_id,game.steam_app_id,game.platforms]);
    const due = last?.version === version
      ? last.at + (delays.get(last.status) ?? Infinity)*day : Date.parse(game.created_at);
    if (due <= now) queue.push({game,version,due});
  }
  return queue.sort((a,b) => a.due-b.due || a.game.id.localeCompare(b.game.id));
}

// Maximum one exact search, one detail and one store page. An incomplete
// response never proves absence and remote pagination URLs are not followed.
export async function reviewNextRawg({games,index,receipts,now,read,budget}) {
  if (!Number.isSafeInteger(budget) || budget < 3) return null;
  const item = reviewQueue(games,index,receipts,now)[0];
  if (!item) return null;
  const {game:g,version} = item;
  const reads = [];
  const finish = (status, extra={}) => ({id:g.id,version,revision:g.updated_at,at:now,
    reads,status,fullRefresh:false,...extra});
  async function get(path) {
    const receipt = {endpoint:path.split('?')[0]};
    reads.push(receipt);
    const data = await read(path,{attempts:1,timeoutMs:3500});
    receipt.sha256 = digest(data);
    return data;
  }
  try {
    const page = await get('/games?search_exact=true&page_size=10&search='+encodeURIComponent(g.title));
    if (!Array.isArray(page?.results) || page.next !== null || page.previous !== null ||
        page.count !== page.results.length || page.count > 10) return finish('incomplete-response');
    if (!page.count) return finish('no-match');
    if (page.count !== 1) return finish('ambiguous-search');
    const [hit] = page.results;
    if (!valid(hit?.id) || norm(hit.name) !== norm(g.title) || !isPublicRawgContentAllowed(hit))
      return finish('search-conflict');
    if (await index.rawgTaken(hit.id)) return finish('ownership-conflict');
    const path = '/games/'+hit.id;
    const info = await get(path);
    if (info?.id !== hit.id || !isPublicRawgContentAllowed(info) || info.tba !== false ||
        norm(info.name) !== norm(g.title) || info.released !== g.release_date ||
        !info.platforms?.some(row => row?.platform?.name === 'PC') ||
        !info.developers?.some(row => norm(row?.name) === norm(g.developer)) ||
        info.parents_count !== 0)
      return finish('edition-review');
    const stores = await get(path+'/stores');
    const ids = completeSteamLinks(stores,info.id);
    if (!ids) return finish('incomplete-response');
    if (!ids.size) return finish('no-store-link');
    if (ids.size !== 1 || !ids.has(g.steam_app_id)) return finish('store-conflict');
    return finish('candidate-for-review',{rawgId:info.id,steamAppId:g.steam_app_id,igdbId:g.igdb_id});
  } catch (error) {
    return finish([404,410].includes(error?.status) ? 'detail-unavailable' : 'provider-failure');
  }
}

// A dated independent observation can supply only its own fields. No
// composite score, review text, claimed ID, freshness timestamp or journal
// entry is produced. Preserve the evidence digest for the guarded operator.
export function sourceObservation(g,index,observation,now) {
  if (!Number.isSafeInteger(now) || !eligible(g,index,now) || observation?.id !== g.id ||
      observation.revision !== g.updated_at || !Number.isSafeInteger(observation.at) ||
      observation.at > now || observation.at < now-3600000 ||
      observation.at < Date.parse(g.updated_at)) return null;
  const {source,at,payload} = observation;
  let fields;
  if (source === 'steam-players' && observation.appId === g.steam_app_id &&
      observation.url === 'https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid='+g.steam_app_id &&
      payload?.result === 1 && Number.isSafeInteger(payload.player_count) && payload.player_count >= 0) {
    fields = {current_players:payload.player_count};
  } else if (source === 'steam-reviews' && observation.appId === g.steam_app_id &&
      observation.url === buildSteamReviewsUrl(g.steam_app_id,{languages:['all'],limit:1}) &&
      Array.isArray(payload?.reviews)) {
    const summary = parseSteamReviewSummary(payload.query_summary);
    if (!summary?.total) return null;
    fields = summary;
  } else return null;
  return {id:g.id,revision:g.updated_at,source,at,appId:g.steam_app_id,
    sha256:digest(observation),fields,fullRefresh:false};
}
