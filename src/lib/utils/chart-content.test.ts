import { expect, it } from 'vitest';
import { eligibleForChart, isSupplementalType } from './chart-content.mjs';
import types from './chart-types.mjs';

it('excludes supplementary releases before ranking without guessing from title words', () => {
  expect(types.length).toBeGreaterThan(0);
  for (const [slug, source, type] of types) {
    expect(isSupplementalType(type)).toBe(true);
    expect(eligibleForChart({ slug, igdb_id: source })).toBe(false);
    expect(eligibleForChart({ slug })).toBe(false);
    expect(eligibleForChart({ slug, igdb_id: -1 })).toBe(true);
  }
  expect(eligibleForChart({ slug: 'a-collection-of-dreams' })).toBe(true);
  expect(isSupplementalType('Standalone Expansion')).toBe(false);
  expect(isSupplementalType('Main Game')).toBe(false);
});

it('uses identity-bound daily classifications before static fallback data', () => {
  const [slug, source] = types[0];
  const daily = new Map([['a',{source,type:'Main Game'}],['b',{source:42,type:'DLC'}]]);
  expect(eligibleForChart({id:'a',slug,igdb_id:source},daily)).toBe(true);
  expect(eligibleForChart({id:'b',slug:'new-item',igdb_id:42},daily)).toBe(false);
  expect(eligibleForChart({id:'b',slug:'corrected',igdb_id:43},daily)).toBe(true);
  expect(eligibleForChart({id:'c',slug,igdb_id:source},daily)).toBe(false);
});
