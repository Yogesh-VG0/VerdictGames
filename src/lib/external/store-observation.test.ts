import { describe, expect, it } from 'vitest';
import { reconcileStoreObservation } from './catalogue-observation.mjs';

const row = { steam_app_id:123, rawg_id:45, release_date:'2024-12-06', release_status:'early_access' };
const rawg = { id:45, released:'2026-12-11', tags:[{name:'Early Access'},{name:'Free to Play'}] };
const store = { steam_appid:123, type:'game', release_date:{coming_soon:false,date:'11 Dec, 2026'},
  genres:[{id:'1',description:'Action'}], is_free:true };
const now = new Date('2026-12-13');
describe('scheduled re-enrichment of an existing game', () => {
  it('accepts two current sources despite an old tag', () => {
    expect(reconcileStoreObservation(row,rawg,123,store,{},now)).toEqual({
      release_status:'released', release_date:rawg.released, monetization:'Free', is_free:true,
    });
  });
  it('never promotes a port or earlier estimate into a worldwide release', () => {
    for (const status of ['released','cancelled','withdrawn','delisted','tba']) {
      expect(reconcileStoreObservation({...row,release_status:status},rawg,123,store,{},now)).not.toHaveProperty('release_date');
    }
    for (const args of [
      [row,rawg,321,store,{}], [row,{...rawg,id:54},123,store,{}],
      [row,rawg,123,{...store,steam_appid:321},{}], [row,rawg,123,{...store,type:'dlc'},{}],
      [row,rawg,123,store,{release_status:'early_access'}],
      [row,rawg,123,{...store,genres:[{id:'70'}]},{}],
      [row,{...rawg,released:'2026-12-12'},123,store,{}],
      [row,{...rawg,tba:true},123,store,{}],
    ]) expect(reconcileStoreObservation(...args as Parameters<typeof reconcileStoreObservation>)).toEqual({});
    expect(reconcileStoreObservation(row,rawg,123,store,{},new Date('2026-12-10'))).toEqual({});
  });
  it('a temporary zero price or an uncorroborated free flag cannot switch the business model', () => {
    for (const details of [store,{...store,is_free:false,price_overview:{initial:999,final:0}}]) {
      expect(reconcileStoreObservation(row,{...rawg,tags:[]},123,details,{},now)).not.toHaveProperty('monetization');
    }
  });
});

import { admissionFailure, catalogueRelease, confirmedIgdb, preserveRefreshEvidence, protectIgdbMilestones } from './catalogue-observation.mjs';
import { igdbEssentialRecord } from './igdb-record.mjs';

describe('synthetic catalogue lifecycle', () => {
  const candidate = { ...rawg, name: 'Harbor Chronicle' };
  it('blocks ambiguous editions, restricted details and non-game records before scoring', () => {
    expect(admissionFailure(candidate, 123, store)).toBeNull();
    for (const type of ['dlc','demo','software','music','video','bundle',undefined]) {
      expect(admissionFailure(candidate, 123, { ...store, type })).toBeTruthy();
    }
    expect(admissionFailure(candidate, 123, null)).toBeTruthy();
    expect(admissionFailure(candidate, 123, { ...store, steam_appid: 456 })).toBeTruthy();
    expect(admissionFailure({ ...candidate, esrb_rating:{slug:'adults-only'} }, null, null)).toBeTruthy();
    expect(admissionFailure(candidate, 123, { ...store, content_descriptors:{ids:[3]} })).toBeTruthy();
    expect(confirmedIgdb({...row,igdb_id:4},candidate,123,{id:5,name:candidate.name})).toBeNull();
    expect(igdbEssentialRecord({ id:5,name:candidate.name,slug:'harbor-chronicle',
      websites:[123,456].map(id=>({url:'https://store.steampowered.com/app/'+id})) })).toBeNull();
  });

  it('uses a current full Steam release over a stale community tag on the same day', () => {
    const stale = { ...row, release_date:candidate.released, release_status:null, tags:['Early Access'] };
    const read = (details: typeof store) => catalogueRelease(stale,candidate,123,details,null,now).fields;
    expect(read(store)).toEqual({ release_date:candidate.released, release_status:'released' });
    expect(read({ ...store, steam_appid: 999 })).not.toHaveProperty('release_status','released');
    expect(read({ ...store, genres:[{id:'70',description:'Early Access'}] })).not.toHaveProperty('release_status','released');
  });

  it('graduates an exact pair and prevents a later refresh from reverting the full date', () => {
    const initial = { ...row, release_status:null, tags:['Early Access'] };
    const { fields } = catalogueRelease(initial,candidate,123,store,null,now);
    expect(fields).toEqual({ release_status:'released',release_date:candidate.released });
    const released = {...initial,...fields};
    for (const releasedDay of [row.release_date,'2027-01-02',null]) {
      expect(catalogueRelease(released,{...candidate,released:releasedDay},123,null,null,now).fields.release_date).toBe(candidate.released);
      expect(protectIgdbMilestones(released,{release_status:'early_access',release_date:releasedDay})).toEqual(fields);
    }
    expect(catalogueRelease(initial,candidate,123,{...store,genres:[{id:70}]},null,now).fields).toEqual({release_date:row.release_date});
    expect(protectIgdbMilestones(row,{release_status:'released',release_date:null})).toEqual({release_date:row.release_date, release_status:'early_access'});
    expect(protectIgdbMilestones(row,fields)).toEqual(fields);
    const legacy = {...row,release_date:null};
    const evidence = { id:77, release_dates:[row.release_date, candidate.released].map((day,i)=>({
      date:Date.parse(day)/1000,date_format:{format:'YYYYMMDD'},status:{name:i?'Full Release':'Early Access'},
    })) };
    const release = {...fields,igdb_id:77};
    expect(protectIgdbMilestones(legacy,release,evidence)).toEqual(fields);
    for (const weak of [{...evidence,id:78}, {...evidence,release_dates:evidence.release_dates.slice(1)}]) {
      expect(protectIgdbMilestones(legacy,release,weak).release_status).toBe('early_access');
    }
  });

  it('keeps a stored Switch 2 correction without applying it to a pending row or another identity', () => {
    const previous = {id:'70fe6b3b-471c-4218-af73-0474975b8992', slug:'donkey-kong-bananza',
      steam_app_id:null, platforms:['Nintendo Switch 2']};
    for (const platforms of [['Nintendo Switch'], ['Nintendo Switch', 'Nintendo Switch 2']]) {
      const patch = { platforms };
      preserveRefreshEvidence(patch, previous);
      expect(patch).toEqual({});
    }
    for (const row of [{...previous, id:'other'}, {...previous, platforms:['Nintendo Switch']}]) {
      const patch = {platforms:['Nintendo Switch']};
      preserveRefreshEvidence(patch, row);
      expect(patch.platforms).toEqual(['Nintendo Switch']);
    }
  });

  it('retains reviewed ports during a pending correction without inventing missing platforms', () => {
    const previous = {
      id:'25aa0a6e-052d-4ce5-9e0c-97471f3cceee', slug:'herdling', steam_app_id:3047750,
      platforms:['PC','PlayStation 5','Nintendo Switch'],
    };
    for (const platforms of [['PC'], ['PC','Nintendo Switch 2'], ['Nintendo Switch','PlayStation 5']]) {
      const partial = { platforms, score:80 };
      preserveRefreshEvidence(partial,previous);
      expect(partial).toEqual({score:80});
    }
    for (const platforms of [previous.platforms, [...previous.platforms,'Nintendo Switch 2']]) {
      const observed = {platforms};
      preserveRefreshEvidence(observed, previous);
      expect(observed.platforms).toEqual(platforms);
    }
    const other = {platforms:['PC']};
    preserveRefreshEvidence(other,{...previous,steam_app_id:1});
    expect(other.platforms).toEqual(['PC']);
  });

  it('requires complete edition evidence before removing an older platform list', () => {
    const previous = {
      id:'0762ef80-12f5-4d10-b7ae-d5f4780d7f56',slug:'nierautomata-game-of-the-yorha-edition',
      steam_app_id:524220,platforms:['PlayStation 4','Xbox Series X|S','Xbox One','Nintendo Switch','PC'],
    };
    const partial = {platforms:['PC']};
    preserveRefreshEvidence(partial,previous);
    expect(partial).toEqual({});
    const differentEdition = {platforms:[...previous.platforms,'Nintendo Switch 2']};
    preserveRefreshEvidence(differentEdition,previous);
    expect(differentEdition).toEqual({});
    const complete = {platforms:['PC','PlayStation 4']};
    preserveRefreshEvidence(complete,previous);
    expect(complete.platforms).toEqual(['PC','PlayStation 4']);
  });

  it('retains previously recorded modes on a partial response without promoting unrelated tags', () => {
    const previous = {tags:['Action', 'Co-op', 'Multiplayer', 'Singleplayer']};
    const partial = {tags:['Indie', 'CoOp']};
    preserveRefreshEvidence(partial, previous);
    expect(partial.tags).toEqual(['Indie', 'CoOp', 'Multiplayer', 'Singleplayer']);
    const refreshed = {tags:['Indie','Multiplayer']};
    preserveRefreshEvidence(refreshed, previous, [{name:'Multiplayer'}]);
    expect(refreshed.tags).toEqual(['Indie','Multiplayer']);
  });

  it('keeps a partial refresh from resetting editorial metadata, player history or review evidence', () => {
    const patch = {score:70,confidence:0,steam_total_count:null,steam_positive_count:null,review_count:1,
      developer:'',publisher:'',cover_image:null,genres:[],tags:['Action'],platforms:[],momentum:0,current_players:0,
      players_updated_at:now.toISOString(),featured:false,slug:'other',website_url:'https://example.org'};
    preserveRefreshEvidence(patch,{steam_total_count:234,tags:['Early Access']});
    expect(patch).toEqual({website_url:'https://example.org'});
  });
});
