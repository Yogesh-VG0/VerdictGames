import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cataloguePathPatterns } from './catalogue-paths.mjs';

test('only approved catalogue routes can match a rewrite, with a single capture', () => {
  const paths = ['/game/a','/game/abc','/developers/a','/developers/a_b'];
  const rules = cataloguePathPatterns(paths).map(src => new RegExp(src));
  for (const path of paths) {
    const matches = rules.map(rule => rule.exec(path)).filter(Boolean);
    assert.equal(matches.length, 1);
    assert.deepEqual([...matches[0]], [path, path.slice(1)]);
  }
  for (const path of ['/game/a/', '/game/ab', '/game/ABC', '/game/a_b', '/game/a/admin', '/api/games/a']) {
    assert.equal(rules.some(rule => rule.test(path)), false);
  }
});

test('reject invalid inventories and expression metacharacters', () => {
  for (const invalid of [[], ['/game/a','/game/a'], ['/game/a|b'], ['/developers/../admin'],
    ['/game/(.*)'], ['/game/' + 'x'.repeat(101)], [null], ['/game/a?b'], ['/admin/users']]) {
    assert.throws(() => cataloguePathPatterns(invalid));
  }
});
