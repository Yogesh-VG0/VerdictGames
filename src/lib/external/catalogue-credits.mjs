import { sameCompany } from '../utils/provider-title.mjs';
// Use role-qualified evidence from the exact app and an already validated
// IGDB identity. Do not turn store-publisher order into developer credit.
const clean = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
const key = value => clean(value).toLowerCase();
const names = entries => Array.isArray(entries) ? entries.map(clean).filter(Boolean) : [];

export function catalogueCredits(rawg, linkedApp, steam, confirmedIgdb) {
  const sameApp = Number.isSafeInteger(linkedApp) && linkedApp > 0 &&
    steam?.type === 'game' && steam.steam_appid === linkedApp &&
    key(steam.name) && key(steam.name) === key(rawg?.name);
  const companies = Array.isArray(confirmedIgdb?.involved_companies) ? confirmedIgdb.involved_companies : [];
  const resolve = role => {
    const primary = clean(rawg?.[role+'s']?.[0]?.name);
    if (!sameApp) return primary;
    const store = names(steam[role+'s']);
    const credits = companies.filter(entry=>entry?.[role]===true).map(entry=>key(entry.company?.name)).filter(Boolean);
    const agreed = store.filter(name=>credits.includes(key(name)));
    if (agreed.length===1 && (!primary || !credits.includes(key(primary)))) return agreed[0];
    if (!primary && store.length===1 && !credits.length) return store[0];
    // The store names other studios and never this company, and IGDB does not
    // support it either. Leave the role open rather than storing a guess.
    if (role==='developer' && primary && store.length && !credits.includes(key(primary)) &&
        ![...store,...names(steam.publishers)].some(name=>sameCompany(name,primary))) return '';
    // No consensus. If the store identifies RAWG's first developer only as
    // publisher, leave the role unresolved instead of assigning it by order.
    if (role==='developer' && primary && store.length &&
        !store.some(name=>key(name)===key(primary)) &&
        names(steam.publishers).some(name=>key(name)===key(primary))) return '';
    return primary;
  };
  return { developer:resolve('developer'), publisher:resolve('publisher') };
}

// Sentiment is shown in source-specific rating panels. A low RAWG rating or
// a critic aggregate alone cannot establish the overall player experience.
export function catalogueDrawbacks(game, igdb) {
  const tags = Array.isArray(game?.tags) ? game.tags.map(tag=>key(tag?.name)) : [];
  if (tags.includes('microtransactions') || tags.includes('in-app purchases')) return ['Contains microtransactions'];
  return !game?.metacritic && !igdb?.aggregated_rating ? ['Limited professional critic coverage'] : [];
}
