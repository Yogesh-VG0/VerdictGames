import { catalogueRows } from '../database/catalogue-d1.mjs';

// Use exactly the catalogue rank and evidence rules of the D1 publisher.
// Never infer a mode from a title, genre or store tag. Keep the returned
// payload limited to bitmaps and pointers into the public card projection.
export function prepareRankedBrowse(games, search, evidence = new Map()) {
  const ids = new Map(search.map(({row}, i) => [row.id, i]));
  const order = [], masks = new Map();
  const allowed = new Set(['mode','min-reviews','genre','platform','year','monetization']);
  for (const {game, facets} of catalogueRows(games, [], evidence)) {
    const index = ids.get(game[0]);
    if (index === undefined || search[index].row.slug !== game[1]) throw Error('Invalid ranked identity');
    const card = search[index].card;
    if (!card || !facets.some(([kind]) => kind === 'browse')) continue;
    const position = order.push(index) - 1;
    for (const [kind, value] of facets) {
      if (!allowed.has(kind)) continue;
      if (kind === 'min-reviews' && !(card.reviewCount >= Number(value))) continue;
      const key = kind + '=' + value;
      if (!masks.has(key)) masks.set(key, Buffer.alloc(Math.ceil(games.length / 8)));
      masks.get(key)[position >> 3] |= 1 << (position & 7);
    }
  }
  return {order, masks: Object.fromEntries([...masks].map(([k,v]) => [k,v.toString('base64')]))};
}
