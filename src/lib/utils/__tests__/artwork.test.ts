import { describe, expect, it } from 'vitest';
import { gxAsset, catalogueCardCover, cardPortraits, matchPortrait, reviewedCataloguePortrait, selectCardArtwork, selectCatalogueArtwork, upcomingGameHref } from '../artwork';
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

describe('catalogue card orientation', () => {
  const cover = 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co4ha1.jpg';
  const scene = 'https://media.rawg.io/media/games/845/84539f8f33fea2c753cca0ce3a6d168f.jpg';
  it('uses only a verified cover for a card, even when an alternate download is needed', () => {
    const steam = 'https://cdn.akamai.steamstatic.com/steam/apps/261550/library_600x900_2x.jpg';
    const row = { id: 'same-record', slug: 'same-game', steam_app_id: 261550, cover_image: steam };
    expect(catalogueCardCover({ ...row, steam_app_id: 100 })).toBe('');
    expect(catalogueCardCover(row)).toBe(steam);
    expect(catalogueCardCover({ ...row, header_image: cover })).toBe(cover);
    expect(cardPortraits(steam, cover)).toEqual({ image: cover, alternate: steam });
    expect(cardPortraits(scene, steam)).toEqual({ image: steam, alternate: undefined });
    expect(cardPortraits(scene, 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/abc.jpg')).toEqual({ image: null, alternate: undefined });
    expect(cardPortraits(null, 'https://unknown.example/cover.jpg').image).toBeNull();
  });
  it('chooses a wide scene for upcoming releases and the original poster for catalogue grids', () => {
    const card = { image: cover, landscapeImage: scene };
    expect(selectCardArtwork(card, true)).toEqual({ image: scene, imageKind: 'artwork', alternate: cover });
    expect(selectCardArtwork(card, false)).toEqual({ image: cover, imageKind: 'cover', alternate: scene });
    expect(selectCardArtwork({ image: scene, landscapeImage: cover }, false).image).toBe(cover);
  });

  it('keeps a single verified source and never retries it as its own alternate', () => {
    expect(selectCardArtwork({ image: scene, landscapeImage: scene }, true).alternate).toBeUndefined();
    expect(selectCardArtwork({ image: null, landscapeImage: scene }, false).image).toBe(scene);
    expect(selectCardArtwork({ image: cover }, true).imageKind).toBe('cover');
    expect(selectCardArtwork({ image: null }, false).image).toBeNull();
  });
});

it('replaces only the known Bannerlord deluxe mismatch on the exact base game', () => {
  const row = {
    id: 'cc5b9d9a-ff11-463c-ae1b-91ec62df3b60', slug: 'mount-and-blade-ii-bannerlord',
    steam_app_id: 261550, is_featured_manual: false,
    cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co5yqz.jpg',
  };
  const expected = 'https://cdn.akamai.steamstatic.com/steam/apps/261550/library_600x900_2x.jpg';
  expect(reviewedCataloguePortrait(row)).toBe(expected);
  expect(selectCatalogueArtwork(row).image).toBe(expected);
  for (const other of [{id:'other'}, {slug:'deluxe'}, {steam_app_id:1}, {is_featured_manual:true}, {cover_image:'new.jpg'}]) {
    expect(reviewedCataloguePortrait({...row,...other})).toBeUndefined();
    expect(selectCatalogueArtwork({...row,...other}).image).not.toBe(expected);
  }
});

it('admits only the vertical GX field from the exact asset origin',()=>{
  const url='https://proxy.gxcorner.games/resizer/assets/dummy_a1.jpg';
  const igdb='https://images.igdb.com/igdb/image/upload/t_cover_big/coabc.jpg';
  const wrapped='https://proxy.gxcorner.games/resizer/igdb/cover_big_2x%2Fco28ha';
  expect(cardPortraits(gxAsset(wrapped,true)).image).toBe('https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co28ha.webp');
  expect(gxAsset(wrapped)).toBeNull();
  expect(gxAsset(wrapped+'%2Fevil',true)).toBeNull();
  expect(gxAsset(wrapped.replace('proxy.', 'other.'),true)).toBeNull();
  expect(cardPortraits(gxAsset(url,true)).image).toBe(url+'#gx-vertical');
  expect(cardPortraits(gxAsset(url)).image).toBeNull();
  expect(cardPortraits(igdb,gxAsset(url,true))).toMatchObject({image:igdb,alternate:url+'#gx-vertical'});
  for(const bad of ['http://proxy.gxcorner.games','https://proxy.gxcorner.games.other.test','https://user@proxy.gxcorner.games','https://proxy.gxcorner.games:9999'])
    expect(gxAsset(bad+'/resizer/assets/dummy_a1.jpg',true)).toBeNull();
});

it('binds the reviewed DELTARUNE poster to its exact blank commercial record', () => {
  const row = {id:'fixture',slug:'deltarune',steam_app_id:1671210,cover_image:null,is_featured_manual:false};
  expect(catalogueCardCover(row)).toContain('/1671210/library_');
  expect(catalogueCardCover({...row,slug:'deltarune-itch'})).toBe('');
  expect(catalogueCardCover({...row,steam_app_id:1})).toBe('');
  expect(catalogueCardCover({...row,is_featured_manual:true})).toBe('');
  expect(catalogueCardCover({...row,cover_image:'https://media.rawg.io/a.jpg'})).toBe('https://media.rawg.io/a.jpg');
});
