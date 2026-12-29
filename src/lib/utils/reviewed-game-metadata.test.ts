import { describe, expect, it } from 'vitest';
import { mapGameRowAt } from '../db/mappers';
import type { GameRow } from '../supabase/types';
import { catalogueCredits, catalogueDrawbacks } from '../external/catalogue-credits.mjs';
import { developerHubCredits, reviewedGameMetadata, reviewedHubMemberships, reviewedStoreDevelopers } from './reviewed-game-metadata.mjs';
import { sitemapRowPaths } from '../seo/sitemap-snapshot.mjs';
import { buildStudioDirectory } from '../services/studio-directory';
import { getGameNotices } from './gameNotices';

const row = {
  id: '0cc4b64d-b705-4e87-92e5-e8dd03ba8e9b', slug: '7-days-to-die', title: '7 Days to Die',
  rawg_id:2255, steam_app_id:251570, igdb_id:5574, release_date:'2013-12-13', release_status:null,
  developer:'Telltale Games', publisher:'Telltale Games', platforms:['Xbox One','PlayStation 4','PC','macOS','Linux'],
  score:69, verdict_score:69, verdict_label:'MIXED', review_count:396482, steam_total_count:397334,
  igdb_rating:36, critic_score:36, community_score:87, tags:['Early Access','RPG'], genres:['RPG'],
  cons:['Below-average player reception','Mixed Steam reception (50% positive)','Written review'],
};
const now = Date.parse('2026-12-23T12:00Z');

describe('store evidence and role safety',()=>{
  it('updates the PC publisher only for the verified original edition and existing credit',()=>{
    const cases=[
      {id:'0ffac633-2462-49cb-9465-dc0b98c186a5',slug:'below',title:'Below',steam_app_id:250680,
        rawg_id:42236,igdb_id:null,publisher:'Microsoft Studios',expected:'Capybara Games'},
      {id:'55ef4fdd-01c6-414f-bdd5-938417c60ccc',slug:'knockout-city',title:'Knockout City',steam_app_id:1301210,
        rawg_id:558984,igdb_id:143615,publisher:'Electronic Arts',expected:'Velan Studios'},
    ];
    for(const {expected,...game} of cases){
      expect(reviewedGameMetadata(game).publisher).toBe(expected);
      for(const changed of [{id:'other'},{slug:'other'},{steam_app_id:1},{rawg_id:1},{igdb_id:1},{title:'Deluxe'},{publisher:'New label'}])
        expect(reviewedGameMetadata({...game,...changed}).publisher).toBeUndefined();
    }
  });
  it('distinguishes the Book of Demons studio from its console port team',()=>{
    const book={id:'17eb8f9a-f308-42b5-beec-868abcca819d',slug:'book-of-demons',steam_app_id:449960,
      title:'Book of Demons',developer:'SONKA',publisher:'505 Games',rawg_id:10638,igdb_id:22747,
      platforms:['PlayStation 4','Xbox One','Nintendo Switch','PC'],release_date:'2018-12-13',
      cover_image:'cover',has_art:true};
    expect(reviewedGameMetadata(book)).toEqual({developer:'Thing Trunk',publisher:'Thing Trunk'});
    const game=mapGameRowAt({...row,...book} as unknown as GameRow,now);
    expect(game).toMatchObject({developer:'Thing Trunk',publisher:'Thing Trunk',platforms:book.platforms,
      releaseDate:book.release_date,reviewCount:row.review_count});
    expect(getGameNotices(game)[0].body).toMatch(/SONKA.*505 Games/);
    expect(getGameNotices({...game,steamAppId:1})).toEqual([]);
    expect(getGameNotices({...game,rawgId:2})).toEqual([]);
    expect(reviewedHubMemberships.some(([id,,,,name])=>id===book.id && name==='Thing Trunk')).toBe(true);
    expect(reviewedStoreDevelopers.some(([id])=>id===book.id)).toBe(false);
    expect(buildStudioDirectory([book])).toEqual([{name:'Thing Trunk',slug:'thing-trunk',count:1,sample:book.title}]);
    for(const change of [{igdb_id:2},{rawg_id:3},{title:'Book of Demons Deluxe'}]) {
      const changed={...book,...change};
      expect(buildStudioDirectory([changed]).map(entry=>entry.name)).toEqual(['SONKA']);
      expect(sitemapRowPaths('games',changed)).not.toContain('/developers/thing-trunk');
    }
    expect(sitemapRowPaths('games',book)).toEqual(['/game/book-of-demons','/developers/thing-trunk']);
    for(const change of [{id:'other'},{slug:'other'},{steam_app_id:1},{igdb_id:2},{rawg_id:3},{title:'Book of Demons Deluxe'}])
      expect(reviewedGameMetadata({...book,...change})).toEqual({});
    expect(reviewedGameMetadata({...book,developer:'New team',publisher:'New label'})).toEqual({});
  });
  it('keeps Terraria PC credits consistent across cards, studios and sitemap without changing score eligibility',()=>{
    const terraria={id:'3c3b1bf3-cb8b-49c2-a2e0-5f8d9aae73c2',slug:'terraria',steam_app_id:105600,
      developer:'Engine Software',publisher:'505 Games',title:'Terraria',igdb_id:1879,rawg_id:422,
      platforms:['Xbox One','PlayStation 4','iOS','PC','macOS','Linux','Nintendo Switch','Android'],
      release_date:'2011-05-16',cover_image:'cover',has_art:true};
    expect(reviewedGameMetadata(terraria)).toEqual({developer:'Re-Logic',publisher:'Re-Logic'});
    const game=mapGameRowAt({...row,...terraria} as unknown as GameRow,now);
    expect(game).toMatchObject({developer:'Re-Logic',publisher:'Re-Logic',platforms:terraria.platforms,
      releaseDate:'2011-05-16',score:69,reviewCount:row.review_count});
    expect(getGameNotices(game)[0].body).toContain('PlayStation Vita');
    expect(getGameNotices({...game,id:'different'})).toEqual([]);
    expect(developerHubCredits(terraria)).toEqual(['Re-Logic']);
    expect(reviewedHubMemberships.some(([id,,,,name])=>id===terraria.id && name==='Re-Logic')).toBe(true);
    expect(reviewedStoreDevelopers.some(([id])=>id===terraria.id)).toBe(false);
    expect(buildStudioDirectory([terraria])).toEqual([{name:'Re-Logic',slug:'re-logic',count:1,sample:'Terraria'}]);
    expect(sitemapRowPaths('games',terraria)).toEqual(['/game/terraria','/developers/re-logic']);
    for(const change of [{id:'other'},{slug:'other'},{steam_app_id:1},{igdb_id:2},{rawg_id:3},{title:'Terraria Deluxe'}])
      expect(reviewedGameMetadata({...terraria,...change})).toEqual({});
    expect(reviewedGameMetadata({...terraria,developer:'New team'})).toEqual({publisher:'Re-Logic'});
    expect(reviewedGameMetadata({...terraria,publisher:'New label'})).toEqual({developer:'Re-Logic'});
    expect(reviewedGameMetadata({...terraria,developer:'Re-Logic',publisher:'Re-Logic'})).toEqual({});
  });
  it('keeps distinct original and full milestones, studio, editions and score inputs',()=>{
    const game=mapGameRowAt(row as unknown as GameRow,now);
    expect(game).toMatchObject({
      developer:'The Fun Pimps',publisher:'The Fun Pimps Entertainment LLC',
      originalEarlyAccessDay:'2013-12-13',releaseDate:'2024-07-25',releaseStatus:'released',
      criticScore:36,communityScore:87,reviewCount:396482,score:69,
      cons:['Written review'],tags:['RPG'],
    });
    expect(game.platforms).toEqual(expect.arrayContaining([...row.platforms,'PlayStation 5','Xbox Series X|S']));
    expect(developerHubCredits(row)).toEqual(['The Fun Pimps']);
    expect(getGameNotices(game)[0]?.body).toContain('2016');
  });
  it('does not reassign other editions, unrelated apps or newer editorial credits',()=>{
    for(const delta of [{id:'different'}, {slug:'other'}, {steam_app_id:1}])
      expect(reviewedGameMetadata({...row,...delta})).toEqual({});
    const amended=reviewedGameMetadata({...row,developer:'New Studio',publisher:'New Publisher'});
    expect(amended.developer).toBeUndefined();
    expect(amended.publisher).toBeUndefined();
  });
  it('prefers matching verified roles over the first RAWG label and leaves conflicts open',()=>{
    const rawg={name:'Game',developers:[{name:'Distribution'}],publishers:[{name:'Distribution'}]};
    const steam={name:'Game',steam_appid:42,type:'game',developers:['Studio'],publishers:['Distribution']};
    const igdb={involved_companies:[
      {company:{name:'Studio'},developer:true,publisher:false},
      {company:{name:'Distribution'},developer:false,publisher:true},
    ]};
    expect(catalogueCredits(rawg,42,steam,igdb)).toEqual({developer:'Studio',publisher:'Distribution'});
    expect(catalogueCredits(rawg,42,steam,null).developer).toBe('');
    expect(catalogueCredits(rawg,41,steam,igdb).developer).toBe('Distribution');
    expect(catalogueCredits(rawg,42,{...steam,name:'Game Remastered'},igdb).developer).toBe('Distribution');
    expect(catalogueCredits(rawg,42,{...steam,developers:['Distribution']},igdb).developer).toBe('Distribution');
  });
  it('does not convert an isolated source rating into generic player criticism',()=>{
    expect(catalogueDrawbacks({rating:3.36,ratings_count:1000},{aggregated_rating:36})).toEqual([]);
    expect(catalogueDrawbacks({tags:[{name:'In-App Purchases'}]},null)).toEqual(['Contains microtransactions']);
  });
  it('corrects SCUM credits and milestones, the Mixtape title and Hellraiser editions only for the exact records',()=>{
    const scum={id:'84b47c7c-6ef0-4afd-8e52-30f73259f080',slug:'scum',title:'SCUM',rawg_id:15268,steam_app_id:513710,igdb_id:31712,
      release_date:'2018-08-01',release_status:null,developer:'Croteam',publisher:'Devolver Digital',platforms:['PC'],
      tags:['Early Access','Survival'],genres:['Action'],pros:[],cons:['Limited professional critic coverage'],score:74,verdict_score:74,
      verdict_label:'WORTH IT',review_count:122943,steam_total_count:122943};
    expect(mapGameRowAt(scum as unknown as GameRow,now)).toMatchObject({developer:'Gamepires',publisher:'Gamepires',
      releaseDate:'2025-06-17',originalEarlyAccessDay:'2018-08-29',releaseStatus:'released',score:74,cons:[]});
    expect(developerHubCredits(scum)).toEqual(['Gamepires']);
    const mixtape={...scum,id:'655d25a2-fcb9-4c1d-bbef-52eed279f41f',slug:'mixtape-2025',title:'Mixtape (2025)',rawg_id:983374,
      steam_app_id:2582320,release_date:'2026-05-07',developer:'Beethoven and Dinosaur',publisher:'Annapurna Interactive'};
    expect(mapGameRowAt(mixtape as unknown as GameRow,now)).toMatchObject({title:'Mixtape',slug:'mixtape-2025',releaseDate:'2026-05-07'});
    const revival={...scum,id:'77e1324e-881f-4707-9606-f3c540a8b0e8',slug:'clive-barkers-hellraiser-revival',title:'Hellraiser',
      rawg_id:1015542,steam_app_id:null,release_date:'2026-10-08',platforms:['PlayStation 5','Nintendo Switch','Xbox Series X|S','PC']};
    const {platforms}=mapGameRowAt(revival as unknown as GameRow,now);
    expect(platforms).toContain('Nintendo Switch 2');
    expect(platforms).not.toContain('Nintendo Switch');
    for(const entry of [scum,mixtape,revival]) expect(reviewedGameMetadata({...entry,id:'other'})).toEqual({});
    expect(reviewedGameMetadata({...mixtape,title:'Mixtape Deluxe'}).title).toBeUndefined();
    expect(reviewedGameMetadata({...scum,publisher:'Jagex'}).publisher).toBeUndefined();
  });
  it('documents app-wide review history without presenting the two totals as additive',()=>{
    const cs2=getGameNotices({slug:'counter-strike-2',steamAppId:730});
    expect(cs2[0].body).toContain('September 27, 2023');
    expect(getGameNotices({slug:'counter-strike-global-offensive',steamAppId:730})[0].body).toContain('overlap');
    expect(getGameNotices({slug:'other',steamAppId:730})).toEqual([]);
  });
});
