import { expect, it } from 'vitest';
import { hasRealScore, studioAverage } from './display-score';
import { rawgRatingEvidence } from './preview-evidence';
import { editionPlatforms } from './reviewed-nintendo-release.mjs';

it('keeps provider-only previews out of averages even with a stale numeric score', () => {
  const preview = {isPreview:true,score:96,verdictLabel:'MUST PLAY'};
  expect(hasRealScore(preview)).toBe(false);
  expect(studioAverage([preview,{score:71,verdictLabel:'WORTH IT'}])).toBe(71);
});
it('distinguishes low-volume ratings from unavailable evidence without changing provider order', () => {
  expect(rawgRatingEvidence(4.79,21)).toEqual({rating:'4.79',count:21,limited:true});
  expect(rawgRatingEvidence(4,100)?.limited).toBe(false);
  for(const [rating,count] of [[0,2],[5,0],[6,1],[4,-1],[4,1.1],[NaN,5]]) {
    expect(rawgRatingEvidence(rating,count)).toBeNull();
  }
});
it('applies storefront platform evidence only to the exact release identity', () => {
  const row = {id:1019942,slug:'the-legend-of-zelda-ocarina-of-time-2',
    name:'The Legend of Zelda: Ocarina of Time',released:'2026-11-05'};
  expect(editionPlatforms(row,['Nintendo Switch'])).toEqual(['Nintendo Switch 2']);
  for (const change of [{id:42},{slug:'other'},{released:'1998-11-21'},{name:'Different game'}]) {
    expect(editionPlatforms({...row,...change},['Nintendo Switch'])).toEqual(['Nintendo Switch']);
  }
});
