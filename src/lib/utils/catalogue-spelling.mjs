import { slugify } from './slug-format.mjs';

// Public representatives only. Keep the original game UUIDs addressable for
// their reviews, lists and libraries. Never copy a sibling's ratings or media.
const sequels = new Map([['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6']]);
const titleKey = value => slugify(value).split('-').map(piece => sequels.get(piece) ?? piece).join('-');

// Input is a complete set of siblings sharing one Steam app. "claimed" means
// the row owns that app in game_sources. Steam alone cannot distinguish ports,
// replacements, bundles or editions. Only collapse matching release evidence.
export function resolveSteamSpelling(group) {
  if (group.length !== 2 || group.filter(row => row.claimed === true).length !== 1) return null;
  const owner = group.find(row => row.claimed);
  const other = group.find(row => !row.claimed);
  if (!other || other.claimed !== false || !sameSpellingPair(owner,other)) return null;
  return {id:other.id, slug:other.slug, app:owner.steam_app_id, target:owner.slug, title:owner.title};
}

function sameSpellingPair(owner,other) {
  if (!Number.isSafeInteger(owner.steam_app_id) ||
      owner.steam_app_id <= 0 || owner.steam_app_id !== other.steam_app_id ||
      !owner.id || !other.id || owner.id === other.id || !owner.slug || !other.slug || owner.slug === other.slug ||
      !owner.title || !other.title || !titleKey(owner.title) || titleKey(owner.title) !== titleKey(other.title) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(owner.release_date) || owner.release_date !== other.release_date ||
      !Number.isFinite(Date.parse(owner.release_date)) || new Date(owner.release_date).toISOString().slice(0,10) !== owner.release_date)
    return false;
  const developer = owner.developer?.trim().toLowerCase();
  const alternate = other.developer?.trim().toLowerCase();
  if (developer && alternate ? developer !== alternate :
      !(Number.isSafeInteger(owner.igdb_id) && owner.igdb_id > 0 && owner.igdb_id === other.igdb_id)) return false;
  return true;
}

// Output of resolveSteamSpelling over all shared apps on 2026-12-25. Require
// exact UUID and Steam identity even on compact ranking reads without a slug.
export const reviewedSpellings = [
  {id:'9ebd98b8-90e7-4ed5-8cc4-dc7a67267bf6',slug:'helldivers-ii',app:553850,target:'helldivers-2',title:'HELLDIVERS 2'},
  {id:'22573eb5-7b1f-49a2-9730-58ee20f0785a',slug:'cities-skylines-ii',app:949230,target:'cities-skylines-2',title:'Cities: Skylines II'},
  {id:'837a23e6-df29-4183-b5d0-eab2a535d5be',slug:'remnant-ii',app:1282100,target:'remnant-2',title:'Remnant 2'},
  {id:'61283e4f-e5e5-4019-887d-6ef4201e80a2',slug:'code-vein-2',app:2362060,target:'code-vein-ii',title:'Code Vein II'},
  // Second provider entries for one release, checked against the exact app on
  // 2026-12-25. Dates or edition words differ, so the automatic rule skips them.
  {id:'29e8388a-1664-42e2-b81a-cd0bbcffce73',slug:'cairn-2025',app:1588550,target:'cairn',title:"Cairn"},
  {id:'db1b4af3-b50f-40dd-afd6-23fd0f63518b',slug:'enshrouded-2024',app:1203620,target:'enshrouded',title:"Enshrouded"},
  {id:'9f968c08-0718-4717-915a-ed59851f103f',slug:'ash-of-gods',app:691690,target:'ash-of-gods-redemption',title:"Ash of Gods: Redemption"},
  {id:'a0a85264-948d-4930-adf9-ab44ac5f4656',slug:'warhammer-40000-space-marine-ii',app:2183900,target:'warhammer-40000-space-marine-2',title:"Warhammer 40,000: Space Marine 2"},
  {id:'d466a192-2f88-4bf2-b512-8a5140975b52',slug:'the-elder-scrolls-online-tamriel-unlimited',app:306130,target:'the-elder-scrolls-online',title:"The Elder Scrolls Online"},
  {id:'772c8c70-a53a-4cd3-ad83-ed4f16323069',slug:'shin-megami-tensei-v-vengeance-digital-deluxe-edition',app:1875830,target:'shin-megami-tensei-v-vengeance',title:"Shin Megami Tensei V: Vengeance"},
];

export function reviewedSpelling(row) {
  return reviewedSpellings.find(entry => entry.id === row.id && entry.app === row.steam_app_id &&
    (row.slug === undefined || row.slug === entry.slug));
}

export function searchSpelling(query) {
  const slug = slugify(query);
  // The retained slug can itself use a different numeral than the display title.
  return reviewedSpellings.find(entry => entry.slug === slug || entry.target === slug)?.title;
}

// Audit only when the existing complete public index is rebuilt. An anonymous
// projection cannot prove ownership, so report new conflicts for review.
export function unreviewedSpellings(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.steam_app_id) continue;
    const group = groups.get(row.steam_app_id);
    if (group) group.push(row);
    else groups.set(row.steam_app_id,[row]);
  }
  const pending = [];
  for (const [app, group] of groups) {
    if (group.length < 2) continue;
    if (group.some((a,i) => group.slice(i+1).some(b =>
      sameSpellingPair(a,b) && reviewedSpelling(a)?.target !== b.slug && reviewedSpelling(b)?.target !== a.slug
    ))) pending.push(app);
  }
  return pending;
}
