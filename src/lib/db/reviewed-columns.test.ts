import { describe, expect, it } from 'vitest';
import { REVIEWED_CARD_COLUMNS, REVIEWED_CARD_COLUMNS_WITH_DESC } from './columns';
import { mapGameRow } from './mappers';
import type { GameRow } from '../supabase/types';

describe.each([REVIEWED_CARD_COLUMNS, REVIEWED_CARD_COLUMNS_WITH_DESC])('Reviewed card identity', columns => {
  it('preserves the exact Pixel Remaster date and leaves remapped identities alone', () => {
    const fields = columns.split(',');
    expect(new Set(fields).size).toBe(fields.length);
    const source = {
      id: '4e7dc8e3-a69e-45b6-af26-b6bc4e733667', slug: 'final-fantasy', title: 'Final Fantasy',
      rawg_id: 1571, steam_app_id: 1173770, igdb_id: 418, release_date: '2002-10-05',
    };
    const projected = Object.fromEntries(Object.entries(source).filter(([key]) => fields.includes(key))) as unknown as GameRow;
    expect(mapGameRow(projected).releaseDate).toBe('2021-07-28');
    expect(mapGameRow({ ...projected, igdb_id: 123 }).releaseDate).toBe('2002-10-05');
  });
});
