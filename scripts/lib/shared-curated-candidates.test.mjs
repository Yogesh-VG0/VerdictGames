import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseRegularCuratedPlacements, matchesReviewedEdition, reviewedCandidates, reviewedOrder, readCuratedAppearanceCounts, refreshSharedCuratedCandidates, updateCuratedShortlists } from './shared-curated-candidates.mjs';
import { publishManagedList } from './curated-publisher.mjs';
import { compareEditorialGames } from '../../src/lib/utils/editorial-eligibility.mjs';

const key = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const now = Date.parse('2026-12-08T10:00Z');
const openWorld = 'top-open-world-adventures';
// A second collection the same open-world fixture also qualifies for.
const actionRpg = 'best-action-rpgs';
const candidate = (n, fields = {}) => ({
  id: key(n), slug: 'test-game-' + n, title: 'Game ' + n, description: 'A standalone story adventure.',
  cover_image: 'https://example.com/cover.jpg', genres: ['Action', 'RPG'], tags: ['Open World', 'Action RPG'],
  release_date: '2025-01-01', release_status: 'released', score: 90, review_count: 4200, confidence: 0.8, ...fields,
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
  let snapshot = updateCuratedShortlists([openWorld, actionRpg], null, first, now);
  assert.equal(snapshot.cursor, key(384));
  assert.equal(snapshot.shortlists[openWorld].length, 24);
  assert.equal(snapshot.shortlists[actionRpg].length, 24);
  snapshot = updateCuratedShortlists([openWorld, actionRpg], snapshot,
    [candidate(385, { score: 99 }), candidate(386, { score: 100, is_adult: true })], now);
  assert.equal(snapshot.cursor, key(0));
  for (const list of [openWorld, actionRpg]) assert.equal(snapshot.shortlists[list][0].id, key(385));
  snapshot = updateCuratedShortlists([openWorld, actionRpg], snapshot, [candidate(385, { cover_image: null })], now);
  for (const list of [openWorld, actionRpg]) assert.ok(!snapshot.shortlists[list].some(game => game.id === key(385)));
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
  const others = [actionRpg];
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

test('puzzle preferences survive the shortlist cutoff, and twelve substitutes cannot publish', async () => {
  const slug = 'puzzle-adventures';
  const reviewed = [
    ['portal-2', 72, 620], ['cube-escape-collection', 133416, 1292940],
    ['inside', 7342, 304430], ['the-case-of-the-golden-idol', 166722, 1677770],
    ['monument-valley', 8900, 1927720], ['tangle-tower', 123775, 359510],
    ['the-room-4-old-sins', 27725, 1361320], ['the-past-within', 147340, 1515210],
    ['chants-of-sennaar', 198499, 1931770], ['machinarium', 2990, 40700],
    ['cocoon', 204627, 1497440], ['the-swapper', 5892, 231160],
  ].map(([name, igdb_id, steam_app_id], i) => candidate(385 + i, {
    slug: name, score: 92 - i, genres: ['Puzzle', 'Adventure'], igdb_id, steam_app_id,
  }));
  const others = Array.from({ length: 384 }, (_, i) => candidate(i + 1,
    { score: 100, genres: ['Puzzle', 'Adventure'] }));
  const first = updateCuratedShortlists([slug, openWorld], null, others, now);
  assert.equal(first.shortlists[slug].length, 24);
  assert.ok(first.shortlists[openWorld].every(row => !Object.hasOwn(row, 'slug')));
  assert.equal(matchesReviewedEdition(slug, others.slice(0, 12), []), false);
  const next = updateCuratedShortlists([slug, openWorld], JSON.parse(JSON.stringify(first)), reviewed, now + 1);
  const shortlist = next.shortlists[slug];
  assert.equal(shortlist.length, 24);
  assert.deepEqual(shortlist.slice(0, 12).map(row => row.slug), reviewed.map(row => row.slug));
  const hydrated = new Map([...others, ...reviewed].map(row => [row.id, row]));
  const sorted = shortlist.map(row => hydrated.get(row.id)).sort((a, b) => compareEditorialGames(slug, a, b));
  const { ids } = chooseRegularCuratedPlacements([], sorted.map(row => row.id), new Set(), new Map());
  const selected = ids.map(id => hydrated.get(id));
  const drift = [...ids];
  [drift[3], drift[4]] = [drift[4], drift[3]];
  assert.deepEqual(reviewedOrder(slug, drift, hydrated), ids);
  drift[3] = others[0].id;
  assert.equal(matchesReviewedEdition(slug, reviewedOrder(slug, drift, hydrated).map(id => hydrated.get(id)), []), false);
  assert.ok(matchesReviewedEdition(slug, selected, []));
  assert.ok(matchesReviewedEdition(slug, selected, ids));
  assert.equal(matchesReviewedEdition(slug, selected, [...ids].reverse()), false);
  assert.equal(matchesReviewedEdition(slug, selected.slice(0, 11), []), false);
  assert.equal(matchesReviewedEdition(slug, [...selected].reverse(), []), false);
  assert.equal(matchesReviewedEdition('critics-and-players-2026', selected, []), false);
  for (const change of [{ id: ids[1] }, { slug: 'renamed' }, { igdb_id: 42 }, { steam_app_id: 42 }]) {
    assert.equal(matchesReviewedEdition(slug, [{ ...selected[0], ...change }, ...selected.slice(1)], []), false);
  }
  // The hosted shortlist may have scanned only three approved games.
  const partial = [...reviewed.slice(0, 3), ...others.slice(0, 21)];
  const read = rows => async (fn, anon) => {
    assert.equal(anon, true);
    return fn((parts, names) => {
      assert.deepEqual(names, reviewed.map(row => row.slug));
      assert.match(parts.join('?'), /is_adult IS FALSE LIMIT 13/i);
      return rows;
    });
  };
  const supplemented = await reviewedCandidates(read([...reviewed].reverse()), slug, partial);
  assert.equal(supplemented.length, 33);
  assert.ok(reviewed.every(row => supplemented.some(item => item.id === row.id)));
  assert.equal(await reviewedCandidates(assert.fail, openWorld, partial), partial);
  for (const bad of [reviewed.slice(1), [...reviewed, reviewed[0]],
    [{ ...reviewed[0], steam_app_id: 7 }, ...reviewed.slice(1)]]) {
    assert.deepEqual(await reviewedCandidates(read(bad), slug, shortlist), []);
  }
  await assert.rejects(reviewedCandidates(() => { throw Error('timeout'); }, slug, partial), /timeout/);

  // Simulate a concurrent change between qualification and the final read.
  const verify = async (rows, expectedItemIds = [], constrainedIds = ids) => {
    let anon = false;
    const tx = parts => {
      if (!parts.raw) return parts;
      const query = parts.join('?').trim();
      if (query.startsWith('SET LOCAL ROLE anon')) anon = true;
      if (query.startsWith('RESET ROLE')) anon = false;
      if (query.includes('FROM public.games')) {
        assert.equal(anon, true);
        return rows;
      }
      assert.doesNotMatch(query, /INSERT|UPDATE|DELETE/);
      return [];
    };
    return publishManagedList({ begin: (mode, fn) => {
      assert.equal(mode, 'read only');
      return fn(tx);
    } }, { slug }, { constrainedIds, hosted: true, preview: true, expectedItemIds });
  };
  const visible = reviewed.map(row => ({ ...row, is_adult: false }));
  assert.equal(await verify([...visible].reverse()), 'would-create');
  assert.equal(await verify(visible.slice(1)), 'preserved');
  assert.equal(await verify(visible, [], [...ids].reverse()), 'preserved');
  assert.equal(await verify(visible, [...ids].reverse()), 'preserved');
  for (const change of [{ igdb_id: 999 }, { steam_app_id: 1 }, { score: 10 }, { is_adult: true }, { is_adult: null }]) {
    assert.equal(await verify([{ ...visible[0], ...change }, ...visible.slice(1)]), 'preserved');
  }
  const stale = updateCuratedShortlists([slug], next, [{ ...reviewed[0], score: 45 }], now + 2);
  assert.equal(stale.shortlists[slug].some(row => row.slug === 'portal-2'), false);
});
