import { describe, expect, it } from 'vitest';
import { studioBuildIndex } from './studio-build-index';

describe('studio prebuild', () => {
  const rows = ['Alias', null, 'Studio', 'Alias', 'studio', '', '__proto__']
    .map((developer, i) => ({ id: String(i), developer }));
  const index = studioBuildIndex(rows);
  it('preserves identity order across exact aliases, nulls and reviewed credits', () => {
    expect(index.names).toEqual(['Alias', 'Studio', 'studio', '__proto__']);
    expect(index.members(['Studio', 'Alias', 'Alias'])).toEqual([rows[0], rows[2], rows[3]]);
    expect(index.members(['', 'missing'])).toEqual([]);
    expect(index.members(['__proto__'])).toEqual([rows[6]]);
    expect(index.credits(['4', '1', '4', 'absent'])).toEqual([rows[1], rows[4]]);
  });
  it('never shares mutable result arrays between studios or metadata reads', () => {
    index.members(['Alias']).push(rows[2]);
    expect(index.members(['Alias'])).toEqual([rows[0], rows[3]]);
  });
});
