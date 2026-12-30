import {describe,expect,it} from 'vitest';
import {importMetadata, importFields} from './import-metadata.mjs';
import {catalogueCredits} from './catalogue-credits.mjs';
import {compareMetadata} from '../../../scripts/lib/metadata-rotation.mjs';
import {metadataReport,dailyMetadataSummary} from '../../../scripts/lib/metadata-report.mjs';

const now=new Date('2026-12-30');
const dev=(name:string)=>({company:{name},developer:true});
const pub=(name:string)=>({company:{name},publisher:true});
const igdb={id:102,name:'Skyrim',slug:'skyrim',game_type:0,updated_at:1700000000,
  platforms:[{name:'Xbox 360'}],genres:[{name:'Role-playing (RPG)'}],
  involved_companies:[dev('Studio A'),dev('Studio B'),pub('Distributor')]};
const rawg={id:90,name:'Skyrim',developers:[{name:'Distributor'}],publishers:[{name:'Distributor'}]};
const steam={type:'game',steam_appid:91,name:'SKYRIM',developers:['Studio A'],publishers:['Distributor']};

describe('offline provider observations',()=>{
  it('uses every confirmed role without a Steam listing, including console exclusives',()=>{
    const name='The Legend of Zelda: Breath of the Wild';
    const result=importMetadata(null,{id:1,name},null,null,{...igdb,name,
      platforms:[{name:'Wii U'},{name:'Nintendo Switch'}]},[],now);
    expect(result.metadata).toEqual({developer:'Studio A, Studio B',publisher:'Distributor',
      platforms:['Wii U','Nintendo Switch'],genres:['RPG']});
    expect(result.receipt.sources).toMatchObject({developer:'igdb',publisher:'igdb',platforms:'igdb',genres:'igdb'});
  });
  it('requires explicit roles and flags mismatched roles without promoting distributors',()=>{
    expect(catalogueCredits(rawg,91,steam,igdb).developer).toBe('Studio A, Studio B');
    expect(catalogueCredits({name:'A',publishers:[{name:'Distributor'}]},null,null,null).developer).toBe('');
    const result=importMetadata(null,rawg,91,{...steam,developers:['Other']},igdb,[],now);
    expect(result.metadata.developer).toBe('');
    expect(result.receipt.mismatches).toContain('developer');
    expect(result.receipt.sources).toMatchObject({developer:'conflict'});
  });
  it('matches trademark and punctuation only on the same app, including a self-published game',()=>{
    const raw={name:'Red Dead Redemption'};
    const exact={...steam,name:'Red Dead: Redemption\u2122\u00ae',developers:['Studio'],publishers:['Studio']};
    expect(catalogueCredits(raw,91,exact,null)).toEqual({developer:'Studio',publisher:'Studio'});
    for(const change of [{name:'Red Dead Redemption Remastered'},{name:'Red Dead Redemption II'},{steam_appid:900}]){
      expect(catalogueCredits(raw,91,{...exact,...change},null).developer).toBe('');
    }
  });
  it('preserves verified hardware and combines explicit Skyrim ports without mixing editions',()=>{
    const port={name:'Skyrim',game_type:11,id:104,platforms:[{name:'Nintendo Switch'}]};
    const source={...igdb,ports:[port,{...port,game_type:8,platforms:[{name:'PlayStation 4'}]},
      {...port,game_type:9,platforms:[{name:'macOS'}]},
      {...port,name:'Skyrim Special Edition',platforms:[{name:'PlayStation 5'}]}]};
    const result=importMetadata({platforms:['PlayStation 3']},rawg,91,
      {...steam,platforms:{windows:true}},source,[],now);
    expect(result.metadata.platforms).toEqual(['PlayStation 3','Xbox 360','Nintendo Switch','PC']);
  });
  it('preserves existing and locked credits, reports the discrepancy daily without exposing values',()=>{
    const row={igdb_id:102,title:'Skyrim',developer:'Old',publisher:'Old',genres:['Platformer'],
      platforms:['PC'],release_status:'released',release_date:'2011-01-01',is_featured_manual:true};
    for(const is_featured_manual of [true,false]) {
      const r=compareMetadata({...row,is_featured_manual},igdb,now);
      expect(r.outcome).toBe('review');
      expect(r.mismatches).toContain('developer');
    }
    const observed=importMetadata(row,rawg,91,steam,igdb,[],now);
    expect(observed.metadata).toMatchObject({developer:'Old',publisher:'Old',platforms:['PC'],genres:['Platformer']});
    expect(observed.fields).toEqual({release_status:'released',release_date:'2011-01-01'});
    const report=metadataReport([{game:'fixture-id',...observed.receipt}]);
    expect(report.order).toEqual(importFields);
    expect(report.observations[0].fields).toEqual(Array(6).fill('stored'));
    const summary=dailyMetadataSummary([{metadata:{metadataReport:report}}]);
    expect(summary).toContain('developer 1');
    expect(summary).not.toMatch(/fixture-id|Old|Studio/);
    expect(dailyMetadataSummary([])).toContain('No field comparison receipts');
  });
  it('defers incompatible status, genre and day observations',()=>{
    const released={...igdb,game_status:{status:'Early Access'},release_dates:[{
      date_format:{format:'YYYYMMDD'},status:{name:'Early Access'},date:Date.parse('2025-07-01')/1000}]};
    const game={...steam,release_date:{coming_soon:false,date:'Jan 1, 2025'},genres:[{description:'Action'}]};
    const result=importMetadata(null,rawg,91,game,released,[],now);
    expect(result.metadata.genres).toEqual([]);
    expect(result.fields).toEqual({release_status:null,release_date:null});
    expect(result.receipt.mismatches).toEqual(expect.arrayContaining(['genres','release_date','release_status']));
  });
});
