import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { browsePage, catalogueRows, compileCatalogueQuery, placeholders, schema, statements } from '../database/catalogue-d1.mjs';

const makeGame = (number, reviewCount = 4000) => ({
  id: String(number).padStart(3, '0'), slug: 'game-' + number, title: 'Game ' + number,
  cover_image: '/example.png', developer: 'Studio', publisher: 'Studio', genres: ['Puzzle'], platforms: ['PC'],
  release_date: '2025-01-01', score: 89, igdb_id: number + 1000, review_count: reviewCount, tags: ['Co-op'],
});

test('qualified discovery facets use the existing index and preserve catalogue order across pages', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const statement of schema) db.exec(statement);
  const games = Array.from({ length: 61 }, (_, index) => makeGame(index, index === 0 ? 999 : 4000));
  const proofs = new Map(games.map(game => [game.id, {
    source: 'igdb', slug: game.slug, providerId: game.igdb_id, modes: ['co-op', 'co-op', 'multiplayer', 'unsupported'],
  }]));
  proofs.get('001').providerId = 9999;
  proofs.delete('002');
  for (const row of catalogueRows(games, [], proofs)) {
    db.prepare(statements.game + placeholders(row.game)).run(...row.game);
    for (const facet of row.facets) db.prepare(statements.facets + placeholders(facet)).run(...facet);
  }
  const args = new URLSearchParams('minReviews=1000&mode=co-op&platform=PC');
  const read = () => {
    const { sql, params } = compileCatalogueQuery('browse', args);
    assert.ok(db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).some(row =>
      row.detail.includes('USING PRIMARY KEY (kind=? AND key=? AND rank>?)')));
    return browsePage(db.prepare(sql).get(...params), args);
  };
  const names = [];
  for (let page = 0; page < 3; page++) {
    const { cards, next } = read();
    names.push(...cards.map(card => card.id));
    if (page === 2) assert.equal(next, null);
    else args.set('after', next);
  }
  assert.deepEqual(names, games.slice(3).map(game => game.id));
  assert.throws(() => compileCatalogueQuery('browse', new URLSearchParams('minReviews=1001')), /Invalid minimum/);
  assert.throws(() => compileCatalogueQuery('browse', new URLSearchParams('mode=anything')), /Invalid game mode/);
  const [legacy] = catalogueRows(games.slice(0, 1));
  assert.ok(legacy.facets.every(([kind]) => kind !== 'mode' && kind !== 'min-reviews'));
});
