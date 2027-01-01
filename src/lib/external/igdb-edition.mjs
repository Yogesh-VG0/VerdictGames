import {titleKey} from '../utils/provider-title.mjs';

const editionWords=/\b(?:edition|edicion|deluxe|goty|game of the year|season pass|ultimate collection|founders pack|premium bundle|collector s box)\b/;
const roman={ii:'2',iii:'3',iv:'4',v:'5',vi:'6',vii:'7',viii:'8',ix:'9',x:'10'};
const key=name=>titleKey(name).replace(/\b(ii|iii|iv|v|vi|vii|viii|ix|x)\b/g,n=>roman[n]).replace(/\bgame of the year(?: edition)?\b/g,'goty').replace(/\bgoty edition\b/g,'goty');
export function sameEdition(title, candidate) {
  const wanted=key(title);
  if (!wanted || !candidate?.name) return false;
  const named=editionWords.test(wanted);
  // An edition's alternative names can include its parent's bare name.
  // Never let an alias conceal a version relationship.
  if (candidate.version_parent!=null || editionWords.test(key(candidate.name))) {
    return named && wanted===key(candidate.name);
  }
  return !named && (wanted===key(candidate.name) ||
    (candidate.alternative_names??[]).some(a=>wanted===key(a.name)));
}

export function editionConflict(title, candidate) {
  if (!candidate) return false;
  return (candidate.version_parent!=null || editionWords.test(key(candidate.name)) || editionWords.test(key(title))) &&
    !sameEdition(title,candidate);
}

// A remake may be its own title rather than the 1990s original. Only
// consider it when the year distinguishes this release from a namesake.
export function editionCandidate(title, year, candidate) {
  if (!sameEdition(title,candidate)) return false;
  if (candidate.game_type===0) return true;
  return [8,9,10].includes(candidate.game_type) && !candidate.version_parent &&
    Number.isSafeInteger(year) && Number.isFinite(candidate.first_release_date) &&
    new Date(candidate.first_release_date*1000).getUTCFullYear()===year;
}

export function savedMatch(title, game) {
  if (!game?.name || !key(title)) return false;
  if (key(title)===key(game.name)) return true;
  if (game.version_parent!=null || game.game_type!==0 || editionConflict(title,game)) return false;
  return (game.alternative_names??[]).some(a=>key(a.name)===key(title));
}

export function reviewIgdb(saved, title, game) {
  return Boolean(saved && game && (game.id!==saved || !savedMatch(title,game)));
}

// Keep provider-specific observations separate from derived and manual fields.
const independentFields = new Set(['rawg_rating','rawg_metacritic','steam_positive_count','review_count',
  'steam_total_count','steam_rating_label','price_current','price_currency','is_free',
  'monetization','enrichment_sources','last_enriched_at']);
export function independentObservations(patch) {
  for (const key of Object.keys(patch)) if (!independentFields.has(key)) delete patch[key];
  return patch;
}
