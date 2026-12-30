import { titleKey } from '../utils/provider-title.mjs';

const clean = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
const key = value => clean(value).toLowerCase();
const entries = values => Array.isArray(values) ? values : [];
const companyKey = name => titleKey(name).replace(/\b(?:inc|llc|gmbh|limited|ltd|corp|d o o)$/u,'').replaceAll(' ','');
export const editionKey = name => titleKey(name).replaceAll(' ','');

export function exactSteamGame(rawg, linkedApp, steam) {
  return Number.isSafeInteger(linkedApp) && linkedApp > 0 && steam?.steam_appid === linkedApp &&
    steam.type === 'game' && !steam.fullgame?.appid && !!editionKey(rawg?.name) &&
    editionKey(steam.name) === editionKey(rawg.name) ? steam : null;
}

function unique(values) {
  const names = new Map();
  for (const text of values) {
    const name = clean(text);
    const id = companyKey(name);
    if (id && !names.has(id)) names.set(id, name);
  }
  return names;
}

export function igdbRoleNames(game, role) {
  return unique(entries(game?.involved_companies)
    .filter(item => item?.[role] === true).map(item => item.company?.name));
}

// IGDB has already passed the edition check. A role can include several
// studios. Agreement on only a publisher never proves a developer credit.
export function roleEvidence(rawg, steam, confirmedIgdb, role) {
  const igdb = igdbRoleNames(confirmedIgdb, role);
  const store = unique(entries(steam?.[role+'s']));
  const fallback = unique(entries(rawg?.[role+'s']).map(entry => entry?.name));
  const result = (group, source) => ({value:[...group.values()].join(', '), source});
  const conflict = {value:'', source:'conflict'};
  const agrees = (left,right) => [...left.keys()].every(k => right.has(k));
  if (igdb.size) {
    if (store.size && !agrees(store,igdb) && !agrees(igdb,store)) return conflict;
    if (!store.size && fallback.size && !agrees(fallback,igdb) && !agrees(igdb,fallback)) {
      // RAWG sometimes treats the sole distributor as developer. Its
      // explicit publisher-only role in IGDB resolves that particular case.
      const publishers = igdbRoleNames(confirmedIgdb,'publisher');
      if (role !== 'developer' || !agrees(fallback,publishers)) return conflict;
    }
    return result(igdb, store.size ? 'igdb+steam' : 'igdb');
  }
  if (store.size) {
    if (fallback.size && !agrees(fallback,store) && !agrees(store,fallback)) return conflict;
    return result(store,'steam');
  }
  if (role === 'developer' && fallback.size) {
    const publishers = igdbRoleNames(confirmedIgdb,'publisher');
    if ([...fallback.keys()].some(name => publishers.has(name))) return conflict;
  }
  return result(fallback, fallback.size ? 'rawg' : 'missing');
}

export function catalogueCredits(rawg, linkedApp, steam, confirmedIgdb) {
  const verified = exactSteamGame(rawg, linkedApp, steam);
  return { developer:roleEvidence(rawg, verified, confirmedIgdb, 'developer').value,
    publisher:roleEvidence(rawg, verified, confirmedIgdb, 'publisher').value };
}

// Sentiment is shown in source-specific rating panels. A low RAWG rating or
// a critic aggregate alone cannot establish the overall player experience.
export function catalogueDrawbacks(game, igdb) {
  const tags = Array.isArray(game?.tags) ? game.tags.map(tag=>key(tag?.name)) : [];
  if (tags.includes('microtransactions') || tags.includes('in-app purchases')) return ['Contains microtransactions'];
  return !game?.metacritic && !igdb?.aggregated_rating ? ['Limited professional critic coverage'] : [];
}
