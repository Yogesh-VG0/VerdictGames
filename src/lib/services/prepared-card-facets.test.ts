import { expect, it } from 'vitest';
import { buildPrivateQueries } from '../../../ops/catalogue/publication/build-private-queries.mjs';

it.each([[418, '2021-07-28'], [419, '2002-10-05'], [null, '2002-10-05']] as const)(
  'uses the same reviewed edition on cards, keyword facets and ranked Browse for IGDB %s',
  (igdb_id, day) => {
    const issued = Date.parse('2026-12-20T03:00:00Z');
    const game = {
      id: '4e7dc8e3-a69e-45b6-af26-b6bc4e733667', slug: 'final-fantasy', title: 'FINAL FANTASY',
      developer: 'Square Enix', publisher: 'Square Enix', steam_app_id: 1173770, rawg_id: 1571,
      igdb_id, release_date: '2002-10-05', release_status: 'released', publicEligible: true,
      review_count: 2345, score: 80, verdict_score: 80, confidence: 0.9, platforms: ['PC'],
      genres: ['RPG'], tags: [], cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1tr1.jpg',
      description: 'A role-playing adventure following four Warriors of Light on their journey to restore balance to the world.',
    };
    const source = { revision: 'a'.repeat(64), generation: 'b'.repeat(64), epoch: 4, count: 1, certificateExpires: issued + 3600000 };
    const pack = buildPrivateQueries({ games: [game], source, issued, expires: issued + 240000,
      orders: [], discoveryEvidence: new Map() }).search.value;
    const [, shape, bytes] = pack.records[0];
    const fields = pack.shapes[shape];
    expect(JSON.parse(bytes)[fields.indexOf('releaseDate')]).toBe(day);
    expect(fields).not.toContain('igdb_id');
    expect(fields).not.toContain('rawg_id');
    const year = 'year=' + day.slice(0, 4);
    expect(Object.keys(pack.postings).filter(key => key.startsWith('year='))).toEqual([year]);
    expect(Object.keys(pack.ranked.masks).filter(key => key.startsWith('year='))).toEqual([year]);
  },
);
