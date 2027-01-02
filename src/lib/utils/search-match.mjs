// Forgiving title lookup over the public slug index. The database query is a
// literal substring match, so "spiderman", "pokemon" or "dark souls 3" miss
// games the catalogue already has.
const numerals = new Map([['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6'], ['vii', '7'],
  ['viii', '8'], ['ix', '9'], ['x', '10'], ['xi', '11'], ['xii', '12'], ['xiii', '13'], ['xiv', '14'], ['xv', '15'], ['xvi', '16']]);
const filler = new Set(['the', 'of', 'a', 'an', 'and']);
const digit = word => numerals.get(word) ?? word;
// A closing "I" is a number ("Schedule I"). Anywhere else it is a word.
const numbered = words => words.map((word, i) => word === 'i' && i && i === words.length - 1 ? '1' : digit(word));

/** @param {string} text */
export function searchWords(text) {
  return numbered(text.normalize('NFKD').toLowerCase().replace(/\p{M}|['’`.]/gu, '').split(/[^a-z0-9]+/).filter(Boolean));
}

// Older slugs dropped accented vowels, so "pokemon" has to reach "pokmon".
function lostAccent(word, part) {
  if (word.length !== part.length + 1 || part.length < 5) return false;
  let i = 0;
  while (i < part.length && word[i] === part[i]) i++;
  return 'aeiou'.includes(word[i]) && word.slice(i + 1) === part.slice(i);
}

// One missing, extra or swapped character.
function close(a, b, shortest = 5) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < shortest) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) ||
    (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

const spoken = new Map(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].map((word, i) => [word, String(i + 1)]));

// Read "gow", "hzd", "p5r", "mw2" or "ffxiv" as initials and numbers. Roman
// endings have two readings, because "ffxiv" may be letters or Final Fantasy 14.
function initialReadings(text) {
  if (!/^[a-z0-9]{2,7}$/.test(text)) return [];
  const split = value => value.match(/\d+|[a-z]/g) ?? [];
  const readings = [split(text)];
  const roman = /^([a-z]+?)(xvi|xiv|xv|xiii|xii|xi|ix|viii|vii|vi|iv|iii|ii|v|x)$/.exec(text);
  if (roman) readings.push([...split(roman[1]), digit(roman[2])]);
  return readings.filter(tokens => tokens.length > 1);
}

// A run of neighbouring title words spells the initials. Any title works, so
// future games need no nickname entry.
function spellsInitials(parts, readings) {
  return readings.some(tokens => parts.some((_, start) => start + tokens.length <= parts.length &&
    tokens.every((token, i) => {
      const part = parts[start + i];
      return /^\d+$/.test(token) ? (spoken.get(part) ?? part) === token : /^[a-z]/.test(part) && part[0] === token;
    })));
}

// Cache only derived tokens for the lifetime of the public index row.
// Membership, ranking and filters are evaluated on every call.
/** @type {WeakMap<object, {slug:string,parts:string[],flat:string}>} */
const tokens = new WeakMap();

/**
 * Rows arrive most popular first. That order breaks ties within a tier.
 * @template {{id:string, slug:string}} T
 * @param {readonly T[]} rows
 * @param {string} query
 * @returns {T[]}
 */
export function matchTitles(rows, query, limit = 72) {
  const words = searchWords(query);
  const joined = words.join('');
  if (joined.length < 2 || words.length > 10) return [];
  const wanted = words.filter(word => !filler.has(word));
  if (!wanted.length) return [];
  // Two characters are only specific enough for a whole title ("Ib") or
  // for initials that carry a number ("r6").
  const brief = joined.length < 3;
  const initials = brief && !/\d/.test(joined) ? [] : initialReadings(words.length === 1 ? query.trim().toLowerCase().replace(/[^a-z0-9]/g, '') : '');
  const wordInitials = new Map(wanted.filter(word => words.length > 1 && word.length > 1 && word.length < 5).map(word => [word, initialReadings(word)]));
  /** @type {T[]} */ const exact = [];
  /** @type {T[]} */ const strong = [];
  /** @type {T[]} */ const spelled = [];
  /** @type {T[]} */ const near = [];
  /** @type {{row: T, hits: number}[]} */ const partial = [];
  const numbers = wanted.filter(word => /^\d+$/.test(word));
  for (const row of rows) {
    let parsed = tokens.get(row);
    if (!parsed || parsed.slug !== row.slug) {
      const parts = numbered(row.slug.split('-'));
      parsed = {slug:row.slug, parts, flat:parts.join('')};
      tokens.set(row, parsed);
    }
    const {parts, flat} = parsed;
    if (flat === joined) exact.push(row);
    else if (brief) { if (spellsInitials(parts, initials)) spelled.push(row); }
    else if (flat.startsWith(joined)) strong.push(row);
    else if (numbers.some(word => !parts.includes(word))) continue;
    else if (wanted.every(word => parts.some(part => part === word || word.length > 2 && part.startsWith(word) || lostAccent(word, part))) ||
      joined.length > 5 && flat.includes(joined)) strong.push(row);
    else if (spellsInitials(parts, initials) || wordInitials.size && wanted.every(word =>
      parts.some(part => part === word || word.length > 2 && part.startsWith(word)) || spellsInitials(parts, wordInitials.get(word) ?? []))) spelled.push(row);
    else {
      const solid = wanted.filter(word => parts.some(part => part === word || word.length > 2 && part.startsWith(word)));
      // A short word may hold the typo ("elden rng") once another word is certain.
      if (wanted.every(word => solid.includes(word) || parts.some(part => close(word, part, solid.length && joined.length > 6 ? 3 : 5)))) near.push(row);
      else if (wanted.length > 1 && solid.some(word => word.length > 3) && solid.length * 2 >= wanted.length) partial.push({ row, hits: solid.length });
    }
  }
  const found = [...exact, ...strong, ...spelled];
  if (found.length) return found.slice(0, limit);
  if (near.length) return near.slice(0, limit);
  // Nothing matches every word. Offer the closest titles instead of a dead end.
  const best = Math.max(0, ...partial.map(({ hits }) => hits));
  return partial.filter(({ hits }) => hits === best).map(({ row }) => row).slice(0, Math.min(limit, 24));
}
