import { describe, expect, it } from 'vitest';
import { admissionFailure } from '../external/catalogue-observation.mjs';
import { catalogueCredits } from '../external/catalogue-credits.mjs';
import { normalizeMixedTitle, canonicalProviderTitle, editionMarker, sameCompany } from './provider-title.mjs';
import { developerHubCredits, reviewedGameMetadata, reviewedPlatformGames, reviewedStoreDevelopers } from './reviewed-game-metadata.mjs';
import { switchEditions } from './reviewed-nintendo-release.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from './game-slug-redirects.mjs';
import { reviewedSpellings, reviewedSpelling } from './catalogue-spelling.mjs';


describe('separate editions',()=>{
  it('rejects an itch or demo entry that links the commercial app',()=>{
    const rawg = {id:667350,name:'Deltarune (itch)',tags:[],genres:[]};
    const steam = {steam_appid:1671210,type:'game',name:'DELTARUNE'};
    expect(admissionFailure(rawg,1671210,steam)).toContain('separate edition');
    expect(admissionFailure({...rawg,name:'Deltarune'},1671210,steam)).toContain('separate edition');
    expect(admissionFailure({id:1,name:'Fixture',genres:[],tags:[]},2,
      {steam_appid:2,type:'game',name:'Fixture'})).toBeNull();
    expect(admissionFailure(rawg,1690940,{steam_appid:1690940,type:'demo',name:'DELTARUNE Demo',
      fullgame:{appid:'1671210'}})).toContain('standalone');
    expect(admissionFailure(rawg,null,null)).toBeNull();
    for (const [title,marker] of [['PEAK (itch)','itch'],['Marathon (Itсh)','itch'],['Tenebris Somnia Demo','demo'],['Demolition Man',null],
      ['Kingdom Hearts HD 2.8 Final Chapter Prologue',null],['Possessor(s)',null]] as const) expect(editionMarker(title)).toBe(marker);
  });
  it('sends second entries for one release to the row with complete evidence',()=>{
    expect(reviewedSpelling({id:'29e8388a-1664-42e2-b81a-cd0bbcffce73',slug:'cairn-2025',steam_app_id:1588550})?.target).toBe('cairn');
    expect(reviewedSpelling({id:'b7a8d489-73ec-464c-b4ca-18655be0369f',slug:'cairn',steam_app_id:1588550})).toBeUndefined();
  });
});

describe('shared provider validation',()=>{
  it('drops a year suffix only with the exact app and a different release year',()=>{
    const steam={name:'Mixtape',type:'game'};
    expect(canonicalProviderTitle('Mixtape (2025)','2026-05-07',steam)).toBe('Mixtape');
    expect(canonicalProviderTitle('Mixtape (2025)','2025-05-07',steam)).toBe('Mixtape (2025)');
    expect(canonicalProviderTitle('Mixtape (2025)','2026-05-07',null)).toBe('Mixtape (2025)');
    expect(canonicalProviderTitle('Mixtape (2025)','2026-05-07',{name:'The Indie Mixtape',type:'game'})).toBe('Mixtape (2025)');
  });
  it('leaves an unsupported developer open and tolerates legal names',()=>{
    const rawg={name:'SCUM',developers:[{name:'Croteam'}],publishers:[{name:'Devolver Digital'}]};
    const steam={name:'SCUM',steam_appid:513710,type:'game',developers:['Gamepires'],publishers:['Gamepires']};
    expect(catalogueCredits(rawg,513710,steam,null).developer).toBe('');
    expect(catalogueCredits(rawg,513710,steam,{involved_companies:[{company:{name:'Croteam'},developer:true}]}).developer).toBe('');
    expect(catalogueCredits(rawg,513710,steam,{involved_companies:[{company:{name:'Gamepires'},developer:true}]}).developer).toBe('Gamepires');
    expect(catalogueCredits({...rawg,developers:[{name:'Gamepires d.o.o.'}]},513710,steam,null).developer).toBe('Gamepires');
    expect(sameCompany('FromSoftware','FromSoftware, Inc.')).toBe(true);
    expect(sameCompany('Chucklefish','ConcernedApe')).toBe(false);
  });
  it('separates Switch consoles from confirmed evidence only',()=>{
    const igdb=(...names:string[])=>({platforms:names.map(name=>({name}))});
    expect(switchEditions(['PC','Nintendo Switch'],igdb('Nintendo Switch 2'))).toEqual(['PC','Nintendo Switch 2']);
    expect(switchEditions(['Nintendo Switch'],igdb('Nintendo Switch','Nintendo Switch 2'))).toEqual(['Nintendo Switch','Nintendo Switch 2']);
    expect(switchEditions(['Nintendo Switch'],igdb('PC'))).toEqual(['Nintendo Switch']);
    expect(switchEditions(['Nintendo Switch'],null)).toEqual(['Nintendo Switch']);
  });
  it('binds every reviewed platform and developer correction to one exact row',()=>{
    for (const list of [reviewedPlatformGames.map(game=>game.id),reviewedStoreDevelopers.map(([id])=>id)])
      expect(new Set(list).size).toBe(list.length);
    const kart=reviewedPlatformGames.find(game=>game.slug==='mario-kart-world')!;
    const row={id:kart.id,slug:kart.slug,steam_app_id:null,platforms:['Nintendo Switch']};
    expect(reviewedGameMetadata(row).platforms).toEqual(['Nintendo Switch 2']);
    // A platform added by a later refresh is not hidden by the review.
    expect(reviewedGameMetadata({...row,platforms:['Nintendo Switch 2','PC']}).platforms).toEqual(['Nintendo Switch 2','PC']);
    const stardew={id:reviewedStoreDevelopers.find(([,slug])=>slug==='stardew-valley')![0],slug:'stardew-valley',steam_app_id:413150,developer:'Chucklefish'};
    expect(developerHubCredits(stardew)).toEqual(['ConcernedApe']);
    expect(reviewedGameMetadata({...stardew,developer:'Editor choice'}).developer).toBeUndefined();
  });
});

it('repairs isolated lookalikes without transliterating Cyrillic titles', () => {
  expect(['MОUSE','Observеr','Marathon (Itсh)','StarСraft II: Legacy of the Void','ШХД: ЗИМА / ITS WINTER'].map(normalizeMixedTitle))
    .toEqual(['MOUSE','Observer','Marathon (Itch)','StarCraft II: Legacy of the Void','ШХД: ЗИМА / ITS WINTER']);
});

it('keeps every reviewed alias and its destination consistent with permanent redirects',()=>{
  for (const entry of reviewedSpellings) {
    const redirects:Record<string,string>=GAME_DETAIL_SLUG_REDIRECTS;
    if(redirects[entry.slug]) expect(redirects[entry.slug]).toBe(entry.target);
    expect(redirects[entry.target]).toBeUndefined();
  }
});
