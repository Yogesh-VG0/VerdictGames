// Forgiving title lookup over the public slug index. The database query is a
// literal substring match, so "spiderman", "pokemon" or "dark souls 3" miss
// games the catalogue already has.
const numerals = new Map([['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6'], ['vii', '7'],
  ['viii', '8'], ['ix', '9'], ['x', '10'], ['xi', '11'], ['xii', '12'], ['xiii', '13'], ['xiv', '14'], ['xv', '15'], ['xvi', '16']]);
const filler = new Set(['the', 'of', 'a', 'an', 'and']);
const digit = word => numerals.get(word) ?? word;

/** @param {string} text */
export function searchWords(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}|['’`.]/gu, '').split(/[^a-z0-9]+/).filter(Boolean).map(digit);
}

// Older slugs dropped accented vowels, so "pokemon" has to reach "pokmon".
function lostAccent(word, part) {
  if (word.length !== part.length + 1 || part.length < 5) return false;
  let i = 0;
  while (i < part.length && word[i] === part[i]) i++;
  return 'aeiou'.includes(word[i]) && word.slice(i + 1) === part.slice(i);
}

// One missing, extra or swapped character.
function close(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) ||
    (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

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
  if (joined.length < 3 || words.length > 10) return [];
  const wanted = words.filter(word => !filler.has(word));
  if (!wanted.length) return [];
  /** @type {T[]} */ const exact = [];
  /** @type {T[]} */ const strong = [];
  /** @type {T[]} */ const near = [];
  for (const row of rows) {
    const parts = row.slug.split('-').map(digit);
    const flat = parts.join('');
    const numbered = wanted.filter(word => /^\d+$/.test(word));
    if (flat === joined) exact.push(row);
    else if (flat.startsWith(joined)) strong.push(row);
    else if (numbered.some(word => !parts.includes(word))) continue;
    else if (wanted.every(word => parts.some(part => part === word || word.length > 2 && part.startsWith(word) || lostAccent(word, part))) ||
      joined.length > 5 && flat.includes(joined)) strong.push(row);
    else if (wanted.every(word => parts.some(part => close(word, part)))) near.push(row);
  }
  const found = [...exact, ...strong];
  return (found.length ? found : near).slice(0, limit);
}
