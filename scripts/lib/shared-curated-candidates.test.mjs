import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseRegularCuratedPlacements, readCuratedAppearanceCounts, refreshSharedCuratedCandidates, updateCuratedShortlists } from './shared-curated-candidates.mjs';

const key = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const now = Date.parse('2026-12-08T10:00Z');
const openWorld = 'top-open-world-adventures';
const coOp = 'best-co-op-games';
const candidate = (n, fields = {}) => ({
  id: key(n), slug: 'test-game-' + n, title: 'Game ' + n, description: 'A standalone story adventure.',
  cover_image: 'https://example.com/cover.jpg', genres: ['Adventure'], tags: ['Open World', 'Co-op'],
  release_date: '2025-01-01', release_status: 'released', score: 90, review_count: 420, confidence: 0.8, ...fields,
});

test('public reads stay bounded and a failed batch cannot advance the checkpoint', async () => {
  for (const size of [384, 129, 0, -1]) {
    let writes = 0, reads = 0, offset = 0;
    const read = async (fn, anon) => {
      if (!anon) return [{ payload: { cursor: key(10) } }];
      reads++;
      return fn((parts, columns, cursor, limit) => {
        if (!parts.raw) return parts;
        assert.equal(cursor, key(10 + offset));
        assert.equal(limit, 48);
        if (size < 0 && offset) throw new Error('timeout');
        const count = size < 0 ? limit : Math.min(size - offset, limit);
        return Array.from({ length: count }, () => candidate(10 + ++offset));
      });
    };
    const result = refreshSharedCuratedCandidates(read, async () => { writes++; }, [openWorld]);
    if (size < 0) await assert.rejects(result, /timeout/);
    else assert.equal((await result).cursor, key(size === 384 ? 394 : 0));
    assert.equal(writes, size < 0 ? 0 : 1);
    assert.equal(reads, 1);
  }
});

test('one public UUID pass updates every list and revisits changed eligibility', () => {
  const first = Array.from({ length: 384 }, (_, i) => candidate(i + 1));
  let snapshot = updateCuratedShortlists([openWorld, coOp], null, first, now);
  assert.equal(snapshot.cursor, key(384));
  assert.equal(snapshot.shortlists[openWorld].length, 24);
  assert.equal(snapshot.shortlists[coOp].length, 24);
  snapshot = updateCuratedShortlists([openWorld, coOp], snapshot,
    [candidate(385, { score: 99 }), candidate(386, { score: 100, is_adult: true })], now);
  assert.equal(snapshot.cursor, key(0));
  for (const list of [openWorld, coOp]) assert.equal(snapshot.shortlists[list][0].id, key(385));
  snapshot = updateCuratedShortlists([openWorld, coOp], snapshot, [candidate(385, { cover_image: null })], now);
  for (const list of [openWorld, coOp]) assert.ok(!snapshot.shortlists[list].some(game => game.id === key(385)));
  assert.throws(() => updateCuratedShortlists([openWorld], null, [candidate(2), candidate(1)], now), /UUID range/);
});

test('a stronger candidate can replace one proven automatic placement without replacing existing reviewed games', () => {
  const retained = Array.from({ length: 12 }, (_, i) => key(i + 1));
  const ranked = [key(14), key(13), ...retained];
  const unchanged = chooseRegularCuratedPlacements(retained, ranked, new Set(), new Map());
  assert.deepEqual(unchanged.ids, retained);
  const result = chooseRegularCuratedPlacements(retained, ranked, new Set([key(3), key(11)]), new Map());
  assert.equal(result.ids.length, retained.length);
  assert.equal(result.ids[10], key(14));
  assert.deepEqual(result.automaticPlacementIds, [key(3), key(14)]);
  assert.ok(result.ids.includes(key(12)));
});

test('uses saved cross-list appearances and skips a repeated challenger in favor of the next qualified game', async () => {
  const retained = Array.from({ length: 12 }, (_, i) => key(i + 1));
  const others = [coOp];
  const ranked = [key(14), key(15), key(13), ...retained];
  const query = async (callback, publicRead) => {
    assert.equal(publicRead, true);
    return callback((sql, other, ids) => {
      assert.match(sql.join(''), /list.owner_id IS NULL AND list.is_public AND list.is_system_managed/);
      assert.deepEqual(other, others);
      assert.deepEqual(ids, ranked);
      return [{ game_id: key(14), appearances: 3 }];
    });
  };
  const counts = await readCuratedAppearanceCounts(query, ranked, [openWorld, ...others], openWorld);
  const result = chooseRegularCuratedPlacements(retained, ranked, new Set([key(11)]), counts);
  assert.equal(result.ids[10], key(15));
  assert.deepEqual(result.automaticPlacementIds, [key(15)]);
  assert.ok(!result.ids.includes(key(14)));
  assert.ok(result.ids.includes(key(12)));
});

test('retires one overrepresented automatic pick only when a stronger candidate qualifies', () => {
  const games = Array.from({length:12}, (_, i) => key(i + 1));
  const counts = new Map([[key(3),5],[key(6),4],[key(8),3]]);
  const auto = new Set([key(6),key(8),key(12)]);
  const ranked = [...games.slice(0,6),key(13),...games.slice(6)];
  const result = chooseRegularCuratedPlacements(games,ranked,auto,counts);
  assert.deepEqual(result.ids,games.map(id => id===key(8) ? key(13) : id));
  assert.deepEqual(chooseRegularCuratedPlacements(games,[...games,key(13)],auto,counts).ids,games);
});
