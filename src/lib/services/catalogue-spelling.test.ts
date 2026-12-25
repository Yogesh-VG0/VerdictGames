import { expect, it } from 'vitest';
import { resolveSteamSpelling, reviewedSpelling, unreviewedSpellings } from '../utils/catalogue-spelling.mjs';
import { browseFacets } from './public-discovery';
import { getGameNotices } from '../utils/gameNotices';
import { dedupePublicCanonicalRows } from '../utils/publicCanonical';
import type { GameRow } from '../supabase/types';

const game = {id:'81a8a527-acee-4d09-9881-86da9b7936d3',slug:'helldivers-2',title:'HELLDIVERS 2',
  steam_app_id:553850,developer:'Arrowhead Game Studios',release_date:'2024-02-08',claimed:true,
  review_count:1122214,verdict_score:81,igdb_id:250616,genres:[],platforms:['PC'],publisher:null};
const alternate = {...game,id:'9ebd98b8-90e7-4ed5-8cc4-dc7a67267bf6',slug:'helldivers-ii',title:'Helldivers II',
  claimed:false,review_count:1120695,verdict_score:77,igdb_id:267925};

it('prefers the verified app owner without merging provider data or removing saved items',()=>{
  expect(resolveSteamSpelling([game,alternate])).toEqual(reviewedSpelling(alternate));
  expect(resolveSteamSpelling([alternate,game])).toEqual(reviewedSpelling(alternate));
  expect(reviewedSpelling({...alternate,steam_app_id:123})).toBeUndefined();
  expect(reviewedSpelling({...alternate,id:'new'})).toBeUndefined();
  expect(getGameNotices({...alternate,steamAppId:553850})[0]?.ctaHref).toBe('/game/helldivers-2');
  const saved = {...alternate,verdict_score:98} as unknown as GameRow;
  expect(dedupePublicCanonicalRows([saved, game as unknown as GameRow])).toEqual([game]);
  expect(dedupePublicCanonicalRows([saved])).toEqual([saved]);
});

it('rejects weaker evidence, distinct editions and changed or unowned titles',()=>{
  for (const change of [{release_date:null},{release_date:'2024-02-09'},{developer:'Unknown publisher'},
    {title:'Helldivers II Deluxe'},{title:'Helldivers III'},{steam_app_id:553851},{claimed:true},
    {developer:''}]) expect(resolveSteamSpelling([game,{...alternate,...change}])).toBeNull();
  expect(resolveSteamSpelling([game,alternate,alternate])).toBeNull();
});

it('counts the Steam owner once before pagination, leaving historical records searchable without review weight',()=>{
  const legacy = {...game,id:'old',slug:'counter-strike-global-offensive',steam_app_id:730,review_count:9471539,release_date:'2012-08-21'};
  const current = {...game,id:'new',slug:'counter-strike-2',steam_app_id:730,review_count:10008127,release_date:'2023-09-27'};
  const games = [legacy,alternate,game,current];
  const result = browseFacets(games,games.map(({id})=>({id,postings:[]})),'2026-12-25');
  expect(result.browse).toEqual([3,2,0]);
  expect(result.years['annual:All']).toEqual([2024,2023]);
  expect(result.years['released:All']).toContain(2012);
});

it('reports new likely aliases without automatically choosing between unverified owners',()=>{
  expect(unreviewedSpellings([alternate,game])).toEqual([]);
  expect(unreviewedSpellings([{...alternate,id:'other'},game])).toEqual([553850]);
  expect(unreviewedSpellings([{...alternate,id:'other',title:'Helldivers 2 Deluxe'},game])).toEqual([]);
});
