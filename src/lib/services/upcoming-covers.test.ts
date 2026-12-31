import { describe, it, expect } from 'vitest';
import { verifiedArt, collectCovers } from '../../../scripts/lib/upcoming-covers.mjs';
import { weekSchedule } from '../../../scripts/lib/week-schedule.mjs';

const row = {id:71, name:'Orbits™', released:'2027-12-31'};
const game = {id:28,name:'Orbits',game_type:{id:0},cover:{image_id:'coabc'},
  release_dates:[{y:2027}], external_games:[{uid:'701',external_game_source:1}]};

describe('Scheduled art',()=>{
  it('requires title and corroboration and rejects ambiguous releases',()=>{
    expect(verifiedArt(row,[game])).toMatchObject({cover:'coabc',app:'701'});
    expect(verifiedArt(row,[game,{...game,id:44}])).toBeUndefined();
    expect(verifiedArt(row,[{...game,name:'Orbits II'}])).toBeUndefined();
    expect(verifiedArt(row,[{...game,release_dates:[]}])).toBeUndefined();
    expect(verifiedArt(row,[{...game,game_type:{id:1}}])).toBeUndefined();
    expect(verifiedArt(row,[game],{steam_app_id:33})?.app).toBeNull();
  });
  it('confirms a developer role with the same catalogue identity',async()=>{
    const entry={...game,release_dates:[],involved_companies:[{developer:true,company:{name:'Lab'}}]};
    const local={rawg_id:row.id,title:row.name,developer:'Lab'};
    expect(await collectCovers([row],[local],async()=>[entry])).toMatchObject({[row.id]:{igdb:game.id}});
    expect(verifiedArt(row,[entry],{...local,rawg_id:333})).toBeUndefined();
  });
  it('shows only exact release dates, excludes month estimates and cancelled games',async()=>{
    const date=Date.parse('2026-12-29')/1000;
    const entry={...game,platforms:[{name:'PC'}],slug:'orbits',first_release_date:date,
      release_dates:[{date,date_format:0,status:6}]};
    const rows=await weekSchedule(date*1000,async()=>[entry,entry,
      {...entry,name:'Other', release_dates:[{date,date_format:1,status:6}]},
      {...entry,name:'Cancelled',release_dates:[{date,date_format:0,status:5}]}]);
    expect(rows.map((x:{name:string})=>x.name)).toEqual(['Orbits']);
  });
});

it('uses a trailing year for search normalization only and retains edition and evidence checks',async()=>{
  const dated={...row,name:'Orbits (2026)'};
  expect(verifiedArt(dated,[game])).toMatchObject({name:dated.name,cover:'coabc'});
  expect(verifiedArt(dated,[{...game,release_dates:[{y:2026}]}])).toBeUndefined();
  expect(verifiedArt(dated,[game,{...game,id:31}])).toBeUndefined();
  expect(verifiedArt({...dated,name:'Orbits Remastered (2026)'},[game])).toBeUndefined();
  const entries=await collectCovers([dated],[],async(_endpoint:string,query:string)=>{
    expect(query).toContain('search "Orbits"');
    return [game];
  });
  expect(entries).toMatchObject({71:{name:dated.name}});
});
