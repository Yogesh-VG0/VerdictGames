const normalize=value=>String(value??'').replace(/[™®]/g,'').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const org=value=>normalize(value).replace(/(?:incorporated|limited|coltd|gmbh|inc|ltd|llc|corp)$/,'');
export function catalogueAgreement(game,source) {
  if (!Number.isSafeInteger(game.igdb_id)||game.igdb_id<=0||game.igdb_id!==source?.id)return 'id';
  const title=normalize(game.title);
  if (!title||![source.name,...(source.alternative_names??[]).map(x=>x.name)].some(n=>normalize(n)===title))return 'name';
  // A base title cannot inherit a derivative's alternative name.
  const edition=/\b(?:ultimate|deluxe|premium|complete|definitive|anniversary|special|collectors?|legendary|game of the year|goty|launch|limited|gold)\s+(?:edition|collection)\b/i;
  const derivative=/^(?:DLC|Expansion|Mod|Pack(?: \/ Addon)?|Bundle|Season|Update|Standalone Mod|Companion App|Episode)$/i;
  if ((derivative.test(source.game_type?.type??'') &&
      game.game_type?.type!==source.game_type.type) || (source.version_parent && !edition.test(game.title))) return 'edition';
  if (normalize(game.title)!==normalize(source.name) &&
      (source.version_parent || derivative.test(source.game_type?.type??'') ||
       (edition.test(source.name)&&!edition.test(game.title)))) return 'edition';
  const year=Number.isFinite(source.first_release_date) && new Date(source.first_release_date*1000).getUTCFullYear();
  const sameYear=Boolean(year && /^\d{4}-\d{2}-\d{2}$/.test(game.release_date??'') && String(year)===game.release_date.slice(0,4));
  const names=[game.developer,...String(game.developer??'').split(/[;|]/)].map(org).filter(Boolean);
  const sameCompany=(source.involved_companies??[]).some(c=>c.developer && names.includes(org(c.company?.name)));
  return sameYear || sameCompany ? null : 'year-or-company';
}
