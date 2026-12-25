import { describe, expect, it } from 'vitest';
import { mapGameRowAt } from '../db/mappers';
import type { GameRow } from '../supabase/types';
import { admissionFailure } from '../external/catalogue-observation.mjs';
import { catalogueCredits } from '../external/catalogue-credits.mjs';
import { canonicalProviderTitle, editionMarker, sameCompany } from './provider-title.mjs';
import { developerHubCredits, reviewedGameMetadata, reviewedPlatformGames, reviewedStoreDevelopers } from './reviewed-game-metadata.mjs';
import { switchEditions } from './reviewed-nintendo-release.mjs';
import { getGameNotices } from './gameNotices';
import { reviewedSpelling } from './catalogue-spelling.mjs';
import { hasLegacyWrongSteamBlend, isLegacySharedSteamListing } from './steam-identity.mjs';

const now = Date.parse('2026-12-25T12:00Z');
const itch = {
  id:'eb9802ad-b53e-4a0b-8cff-c811ab200fe5', slug:'deltarune-itch', title:'Deltarune (itch)', rawg_id:667350, steam_app_id:1671210,
  igdb_id:null, steam_url:'https://store.steampowered.com/app/1671210', release_date:'2018-10-30', release_status:null,
  developer:'8-4', publisher:'8-4', platforms:['macOS','PC'], genres:['RPG'], tags:[], score:93, verdict_score:93, verdict_label:'MUST PLAY',
  score_source:'steam', review_count:96223, steam_total_count:98151, user_score:99, community_score:99, confidence:0.92,
  current_players:2045, players_updated_at:'2026-12-25T10:00:00Z', price_current:2499, price_lowest:1999,
  monetization:'Paid', is_free:false, description:'Here to download the game? Download Chapter 1 & 2 for free now',
  pros:['Overwhelmingly Positive on Steam (99% positive from 96K reviews)','Healthy player count of 1,739 concurrent'], cons:[],
};

describe('separate editions',()=>{
  it('keeps the itch.io demo addressable without the paid game evidence',()=>{
    const game = mapGameRowAt(itch as unknown as GameRow,now);
    expect(game).toMatchObject({ id:itch.id, slug:'deltarune-itch', title:'DELTARUNE Demo (Chapters 1 & 2)', releaseDate:'2018-10-30',
      developer:'Toby Fox', publisher:'Toby Fox', isFree:true, monetization:'Free', score:0, verdictLabel:'NOT YET RATED', reviewCount:0, pros:[] });
    for (const key of ['steamAppId','steamUrl','currentPlayers','priceCurrent','priceLowest','userScore','steamReviewCount','communityScore','scoreSource'] as const)
      expect(game[key]).toBeUndefined();
    expect(getGameNotices(game)[0].ctaHref).toBe('https://store.steampowered.com/app/1671210/');
    expect(isLegacySharedSteamListing('deltarune-itch',1671210) && hasLegacyWrongSteamBlend(itch)).toBe(true);
    // A future commercial row owns the app without inheriting this fence.
    expect(isLegacySharedSteamListing('deltarune',1671210)).toBe(false);
    expect(reviewedGameMetadata({...itch,id:'other',slug:'deltarune'})).toEqual({});
  });
  it('rejects an itch or demo entry that links the commercial app',()=>{
    const rawg = {id:667350,name:'Deltarune (itch)',tags:[],genres:[]};
    const steam = {steam_appid:1671210,type:'game',name:'DELTARUNE'};
    expect(admissionFailure(rawg,1671210,steam)).toContain('separate edition');
    expect(admissionFailure({...rawg,name:'Deltarune'},1671210,steam)).toBeNull();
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
    expect(catalogueCredits(rawg,513710,steam,{involved_companies:[{company:{name:'Croteam'},developer:true}]}).developer).toBe('Croteam');
    expect(catalogueCredits(rawg,513710,steam,{involved_companies:[{company:{name:'Gamepires'},developer:true}]}).developer).toBe('Gamepires');
    expect(catalogueCredits({...rawg,developers:[{name:'Gamepires d.o.o.'}]},513710,steam,null).developer).toBe('Gamepires d.o.o.');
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
