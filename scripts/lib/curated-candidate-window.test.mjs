import assert from 'node:assert/strict';
import test from 'node:test';
import { nextRegularCuratedList, readCuratedCandidateWindow } from './curated-candidate-window.mjs';

const key = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');

test('a repeatedly missed slot cannot lock regular lists out of the rotation', async () => {
  const lists = Array.from({ length: 21 }, (_, index) => `list-${index}`);
  const attempted = [];
  const clockSelected = new Set();
  const read = query => query((strings) => {
    assert.match(strings.join(''), /metadata->>'regularRotation' = 'true'/);
    assert.doesNotMatch(strings.join(''), /status = 'success'/);
    return attempted.length ? [{ slug: attempted.at(-1), status: 'error' }] : [];
  });

  for (let slot = 0; attempted.length < lists.length * 2; slot++) {
    if (slot % 3 === 1) continue;
    clockSelected.add(lists[slot % lists.length]);
    attempted.push(await nextRegularCuratedList(read, lists));
  }
  assert.equal(clockSelected.size, 14);
  assert.deepEqual(attempted, [...lists, ...lists]);
});

test('a successful list receipt resumes its own public UUID range and wraps at the end', async () => {
  const data = Array.from({ length: 203 }, (_, i) => ({ id: key(i + 1) }));
  const calls = [];
  let previous;
  const read = (query, isPublic) => query((strings, ...values) => {
    if (!isPublic) {
      assert.deepEqual(values, ['top-open-world-adventures']);
      assert.match(strings.join('?'), /status = 'success'/);
      return previous ? [{ cursor: previous }] : [];
    }
    const [cursor, limit] = values;
    assert.equal(limit, 96);
    calls.push(cursor);
    return data.filter(row => row.id > cursor).slice(0, limit);
  });
  const observed = [];
  for (let batch = 0; batch < 3; batch++) {
    const result = await readCuratedCandidateWindow(read, 'top-open-world-adventures');
    previous = result.nextCursor;
    observed.push(...result.ids);
  }
  assert.deepEqual(calls, [key(0), key(96), key(192)]);
  assert.deepEqual(observed, data.map(row => row.id));
  assert.equal(previous, key(0));
});

test('a malformed persisted cursor fails before the public read', async () => {
  await assert.rejects(readCuratedCandidateWindow((query, isPublic) => {
    assert.equal(isPublic, undefined);
    return [{ cursor: 'wrong' }];
  }, 'fixture'), /Invalid curated candidate cursor/);
});
