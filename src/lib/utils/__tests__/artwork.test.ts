import { describe, expect, it } from 'vitest';
import { matchPortrait, reviewedCataloguePortrait, upcomingGameHref } from '../artwork';
describe('real-title artwork disambiguation', () => {
  const game = { name:'Exodus (Archetype Entertainment)',slug:'exodus-archetype-entertainment',released:'2027-04-07' };
  const correct = { name:'Exodus',slug:'exodus',year:2027,companies:['Archetype Entertainment'],aliases:[],image:'correct.jpg' };
  it('rejects the older same-name game and matches the studio', () => {
    const unrelated = { name:'Exodus',year:1997,companies:['Other Studio'],aliases:[],image:'wrong.jpg' };
    expect(matchPortrait(game,[unrelated,correct])).toBe('correct.jpg');
    expect(matchPortrait(game,[unrelated])).toBeNull();
  });
  it('rejects ambiguity rather than selecting whichever provider row was last', () => {
    expect(matchPortrait(game,[correct,{...correct,slug:'exodus-2027',image:'ambiguous.jpg'}])).toBeNull();
  });
});
it('keeps certified game links and uses reviewed official destinations for provider-only previews', () => {
  const game = { slug: 'havencraft', rawgId: 1020689, name: 'HavenCraft' };
  expect(upcomingGameHref({ ...game, catalogueId: 'game-id' })).toBe('/game/havencraft');
  expect(upcomingGameHref(game)).toBe('https://store.steampowered.com/app/2481240/HavenCraft/');
  expect(upcomingGameHref({ ...game, name: 'Unexpected edition' })).toBeUndefined();
});

it('uses the signed portrait on the exact legacy card while preserving other identities and manual art', () => {
  const game = { id: '009d6bbd-314b-8be3-8ae4-cbe7dff68cf8', slug: 'rayman-legends-retold', steam_app_id: 4084710,
    cover_image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4084710/header.jpg' };
  expect(reviewedCataloguePortrait(game)).toContain('/library_capsule_2x.jpg');
  expect(reviewedCataloguePortrait({ ...game, steam_app_id: 207490 })).toBeUndefined();
  expect(reviewedCataloguePortrait({ ...game, is_featured_manual: true })).toBeUndefined();
  expect(reviewedCataloguePortrait({ ...game, cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/cover.jpg' })).toBeUndefined();
});
