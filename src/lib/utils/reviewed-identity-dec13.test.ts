import { expect, it } from 'vitest';
import { isReviewedIgdbMismatch } from './reviewed-igdb-identity.mjs';
import { reviewedDelistedOffers, reviewedGameMetadata as reviewedIgdbMetadata } from './reviewed-game-metadata.mjs';

it.each(reviewedDelistedOffers)('quarantines only the conflicting free offer for $slug', ({id,slug,app}) => {
  const row = {id,slug,steam_app_id:app,monetization:'Free',is_free:false};
  expect(reviewedIgdbMetadata(row).monetization).toBe('Unknown');
  for (const change of [{id:'other'}, {slug:'edition'}, {steam_app_id:1}, {is_free:true}, {monetization:'Paid'}])
    expect(reviewedIgdbMetadata({...row,...change}).monetization).toBeUndefined();
});

it.each([
  [
    'journey',
    'b2da267c-6372-40a8-a11a-252bbeefdfbe',
    638230,
    3254,
    15467,
    90,
    'co26fw',
    'mq7moenvlgnqyclhdsw0',
  ],
  ['final-fantasy', '4e7dc8e3-a69e-45b6-af26-b6bc4e733667', 1173770, 1571, 418, 95, 'co1tr1', 'sc9ge7'],
  [
    'total-war-warhammer',
    'd8fab0b2-4e0b-4485-8bcf-12aa03af8f59',
    364360,
    9845,
    28028,
    88,
    'co2rq0',
    'acdizxsx0dw023jvwor3',
  ],
] as const)(
  'rejects the incorrect IGDB link for %s without rewriting corrected editions',
  (slug, id, steam_app_id, rawg_id, igdb_id, critic_score, cover, screen) => {
    const image = (key: string) => 'https://images.igdb.com/igdb/image/upload/t_cover_big/' + key + '.jpg';
    const row = {
      slug,
      id,
      steam_app_id,
      rawg_id,
      igdb_id,
      critic_score,
      release_date: '2002-10-05',
      cover_image: image(cover),
      header_image: image(screen),
      screenshots: [image(screen)],
      review_count: 100,
      steam_total_count: 100,
      community_score: 87,
      score_source: 'steam',
    };
    expect(isReviewedIgdbMismatch(steam_app_id, igdb_id, rawg_id)).toBe(true);
    const change = reviewedIgdbMetadata(row);
    expect(change.igdb_id).toBe(null);
    expect(change.critic_score).toBeNull();
    if (slug !== 'total-war-warhammer') {
      expect(change.cover_image).toContain('/' + steam_app_id + '/');
      expect(change.header_image).toContain('/' + steam_app_id + '/');
    } else expect(change.cover_image).toBeUndefined();
    if (slug === 'final-fantasy') expect(change.reviewed_identity_release_date).toBe('2021-07-28');
    for (const key of ['id', 'slug', 'steam_app_id', 'rawg_id', 'igdb_id'])
      expect(reviewedIgdbMetadata({ ...row, [key]: null })).toEqual({});
    expect(reviewedIgdbMetadata({ ...row, igdb_id: 1352 })).toEqual({});
    expect(reviewedIgdbMetadata({ ...row, is_featured_manual: true }).cover_image).toBeUndefined();
  },
);
