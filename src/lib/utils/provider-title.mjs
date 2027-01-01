// Provider titles carry disambiguation that is not part of a game's name.
// Shared by both importers and the offline identity scan.
/** @param {string | null | undefined} value */
export const titleKey = value => String(value ?? '').replace(/[™®©]/g, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** @param {string | null | undefined} a @param {string | null | undefined} b */
export function sameTitle(a, b) {
  return Boolean(titleKey(a)) && titleKey(a) === titleKey(b);
}

/** @param {string | null | undefined} title */
export function yearSuffix(title) {
  const match = String(title ?? '').match(/^(.*\S)\s*\(((?:19|20)\d\d)\)$/);
  return match ? { title: match[1], year: Number(match[2]) } : null;
}

// A year suffix separates two same-name provider entries. Drop it only when
// the exact linked Steam app uses the plain name for this release.
/** @param {string} title @param {string | null | undefined} released @param {{name?:string,type?:string} | null | undefined} steam */
// Repair isolated lookalikes inside predominantly Latin words only.
// Cyrillic words, including mixed-language titles, remain unchanged.
export function normalizeMixedTitle(title) {
  const visual = new Map([...('АВЕКМНОРСТХаеорсух')].map((v,i)=>[v,'ABEKMHOPCTXaeopcyx'[i]]));
  return title.replace(/\p{L}+/gu, word => {
    const chars = [...word];
    const latin = chars.filter(c => /[a-z]/i.test(c)).length;
    if (latin < 2 || latin !== chars.length - 1) return word;
    return chars.map(c=>visual.get(c) ?? c).join('');
  });
}

export function canonicalProviderTitle(title, released, steam) {
  title = normalizeMixedTitle(title);
  const suffix = yearSuffix(title);
  if (!suffix || steam?.type !== 'game' || yearSuffix(steam.name) || !sameTitle(steam.name, suffix.title)) return title;
  return Number(String(released ?? '').slice(0, 4)) === suffix.year ? title : suffix.title;
}

// Separate distributions of a game. An itch.io page or demo keeps its own
// identity and never owns the commercial app's reviews, price or players.
/** @param {string | null | undefined} title */
export function editionMarker(title) {
  const text = String(title ?? '').trim();
  const bracket = text.match(/\((it[cс]h(?:\.io)?|demo|prologue|playtest|beta|alpha|mod|fan ?made)\)$/i)?.[1] ??
    text.match(/(?:^|[\s:–-])(demo|playtest|open beta|closed beta)(?: version)?$/i)?.[1];
  return bracket ? bracket.toLowerCase().replace('с', 'c').replace('.io', '') : null;
}

const legal = /\b(?:inc|incorporated|llc|ltd|limited|gmbh|s ?a ?s|s ?r ?l|co|corp|corporation|company|ab|oy|as|bv|plc|kk|k k|pty)\b/g;
const generic = /\b(?:games?|studios?|entertainment|interactive|software|productions?|digital|publishing|team|the)\b/g;
/** @param {string | null | undefined} value */
const company = value => {
  const named = titleKey(value).replace(legal, ' ').replace(/\s+/g, ' ').trim();
  const core = named.replace(generic, ' ').replace(/\s+/g, '');
  return core.length >= 3 ? core : named.replace(/\s+/g, '');
};
/** @param {string | null | undefined} a @param {string | null | undefined} b */
export function sameCompany(a, b) {
  const left = company(a), right = company(b);
  return Boolean(left && right) && (left === right ||
    Math.min(left.length, right.length) >= 4 && (left.startsWith(right) || right.startsWith(left)));
}
