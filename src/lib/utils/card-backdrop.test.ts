import { expect, it } from 'vitest';
import { cardBackdrop, cardPortraits } from './artwork';
import { reviewedUpcomingArtwork } from './reviewed-upcoming-artwork';

it('accepts exact game image hosts and keeps portrait artwork first', () => {
  const wide='https://media.rawg.io/media/games/abc.jpg';
  expect(cardBackdrop(undefined, wide)).toBe(wide);
  expect(cardBackdrop('https://is1-ssl.mzstatic.com/image/thumb/app.jpg')).toBeTruthy();
  expect(cardBackdrop('https://media.rawg.io.fake.test/media/games/a.jpg','https://fake.steamstatic.com/steam/apps/1/a.jpg')).toBeNull();
  for (const [id,title] of [[1018092,'Alien: Isolation 2'], [964145,'Fate/Extra Record']] as const) {
    const art=reviewedUpcomingArtwork(id,title);
    expect(cardPortraits(wide,art?.portrait).image).toBe(art?.portrait);
    expect(reviewedUpcomingArtwork(id,title+' Remake')).toBeUndefined();
  }
});
