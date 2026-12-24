const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const name = s => typeof s === 'string' ? s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase() : '';
const providers = ['rawg','steam','igdb'];

function releaseDay(value) {
  if (typeof value !== 'string' || !/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(value)) return null;
  const date = new Date(value+' UTC');
  if (!Number.isFinite(+date) || date.toLocaleDateString('en-US',
    {year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}) !== value) return null;
  return date.toISOString().slice(0,10);
}

// Pass a complete, concurrent snapshot of the relevant games and source
// claims, including other owners of these provider IDs. This is evidence for
// review only. It cannot attach an identity, change ratings or mark freshness.
const editions=new Map([[4,'standalone expansion'],[8,'remake'],[9,'remaster'],[10,'expanded game'],[11,'port']]);

export function auditRemasterIdentity(input) {
  return auditEditionIdentity(input,9);
}

// This method validates an existing game's separately reviewed edition type.
// It is never an insertion rule. A provider change requires a fresh review.
export function auditEditionIdentity({game,igdb,external,steam,games,claims,relatedStores=[]}={},expectedType) {
  const reject = reason => ({candidate:false,reason});
  if (!game?.id || !game.slug || game.withdrawn!==false || game.is_adult!==false ||
      game.igdb_id!==null || !positive(game.rawg_id) || !positive(game.steam_app_id) ||
      !Array.isArray(game.platforms) || !game.platforms.includes('PC') || ![null,'released'].includes(game.release_status))
    return reject('local');
  if (!positive(igdb?.id) || !editions.has(expectedType) || igdb.game_type!==expectedType || !positive(igdb.parent_game) ||
      igdb.parent_game===igdb.id || igdb.version_parent!=null || !igdb.cover?.image_id ||
      !Array.isArray(igdb.platforms) || !igdb.platforms.some(p=>p?.id===6)) return reject(expectedType===9?'remaster':'edition');
  const app=game.steam_app_id;
  // A second Steam reference may be a paid unlock for a free client.
  // Require Steam itself to identify that relationship. Never transfer the
  // app ID or review pool from an add-on to the game.
  if (expectedType!==9 && relatedStores?.length) return reject('links');
  if (!Array.isArray(igdb.external_games) || !Array.isArray(relatedStores)) return reject('links');
  const links=igdb.external_games.filter(link=>link?.external_game_source?.name==='Steam');
  if (links.length!==relatedStores.length+1 || new Set(links.map(l=>l.uid)).size!==links.length ||
      !links.some(l=>l.id===external?.id && l.uid===String(app) && l.url===external?.url)) return reject('links');
  for (const link of links) {
    if (link.uid===String(app)) continue;
    const store=relatedStores.find(s=>String(s?.app)===link.uid);
    if (!positive(store?.app) || store.type!=='dlc' || store.success!==true ||
        store.fullgame?.appid!==String(app) || name(store.fullgame.name)!==name(game.title) ||
        link.url!=='https://store.steampowered.com/app/'+link.uid) return reject('links');
  }
  if (!positive(external?.id) || external.game!==igdb.id || external.uid!==String(app) ||
      ![external.url,game.steam_url].some(Boolean) ||
      [external.url,game.steam_url].some(url=>url!=null && (typeof url!=='string' ||
        !new RegExp('^https://store[.]steampowered[.]com/app/'+app+'(?:/[A-Za-z0-9_-]*)?/?$').test(url))) ||
      steam?.app!==app || steam.type!=='game' || steam.platforms?.windows!==true ||
      steam.ea!==false || steam.launch?.coming_soon!==false)
    return reject('storefront');
  if (!name(game.title) || name(game.title)!==name(igdb.name) || name(steam.title)!==name(igdb.name))
    return reject('title');
  const day=releaseDay(steam.launch.date);
  if (!day || day!==game.release_date || !Number.isSafeInteger(igdb.first_release_date) ||
      igdb.first_release_date<=0 || igdb.first_release_date>253402300799 ||
      new Date(igdb.first_release_date*1000).toISOString().slice(0,10)!==day)
    return reject('date');
  const credits=new Set(Array.isArray(steam.developers) ? steam.developers.map(name).filter(Boolean) : []);
  const developer=Array.isArray(igdb.involved_companies) && igdb.involved_companies.find(c=>c?.developer===true && credits.has(name(c.company?.name)));
  if (!credits.has(name(game.developer)) || !developer) return reject('developer');
  const ids={rawg:game.rawg_id,steam:app,igdb:igdb.id};
  if (!Array.isArray(games) || !Array.isArray(claims) || games.some(g=>!g?.id) || claims.some(c=>!c?.game_id) ||
      games.filter(g=>g.id===game.id && g.igdb_id===null && g.rawg_id===game.rawg_id && g.steam_app_id===app).length!==1 ||
      games.some(g=>g.id!==game.id && (g.rawg_id===game.rawg_id || g.steam_app_id===app || g.igdb_id===igdb.id)))
    return reject('owner');
  for (const source of providers) {
    const key=String(ids[source]);
    const related=claims.filter(c=>c.source_name===source && (c.game_id===game.id || c.source_game_id===key));
    if (related.length>1 || (source!=='igdb' && !related.length) ||
        related.some(c=>c.game_id!==game.id || c.source_game_id!==key)) return reject('claim');
  }
  return {candidate:true,kind:editions.get(expectedType),gameId:game.id,parentIgdbId:igdb.parent_game,
    ...ids,externalId:external.id,releaseDate:day,localDeveloper:game.developer,igdbDeveloper:developer.company.name};
}
