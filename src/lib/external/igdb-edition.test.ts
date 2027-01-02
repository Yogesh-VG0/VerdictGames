import {expect,it} from 'vitest';
import {sameEdition,editionCandidate,independentObservations,reviewIgdb} from './igdb-edition.mjs';
import {collectRotationEvidence} from '../../../scripts/lib/rotation-budget.mjs';
it.each(['Resident Evil 3','Persona 5 Royal','Helldivers II'])('keeps the base release for %s', title=>{
  expect(sameEdition(title,{name:title})).toBe(true);
  expect(sameEdition(title,{name:title+': Deluxe Edition',version_parent:5,alternative_names:[{name:title}]})).toBe(false);
  expect(sameEdition(title,{name:title,version_parent:5})).toBe(false);
});
it('accepts only the named version of the right game',()=>{
  const version={name:'Fallout 3: Game of the Year Edition',version_parent:12};
  expect(sameEdition('Fallout 3: Game of the Year Edition',version)).toBe(true);
  for(const title of ['Fallout 3','Fallout 4 GOTY','Fallout 3 Deluxe Edition']) expect(sameEdition(title,version)).toBe(false);
  expect(sameEdition('Helldivers II',{name:'Helldivers 2',alternative_names:[{name:'Helldivers II'}]})).toBe(true);
});
it('rejects a saved special edition even when the type is main game',async()=>{
  const rejected=new Map();
  const data=await collectRotationEvidence([{title:'Helldivers II',igdb_id:267925}],async()=>[
    {id:267925,name:'Helldivers II: Super Citizen Edition',game_type:0,version_parent:250616}],rejected);
  expect(rejected.get(267925)).toBe('edition');
  expect(data.size).toBe(0);
});

it('distinguishes a remake by year without accepting editions, DLC or an unrelated game',()=>{
  const row={name:'Resident Evil 3',game_type:8,first_release_date:1585872000};
  expect(editionCandidate(row.name,2020,row)).toBe(true);
  expect(editionCandidate(row.name,1999,row)).toBe(false);
  expect(editionCandidate(row.name,2020,{...row,game_type:1})).toBe(false);
  expect(editionCandidate('Out There: Omega Edition',2018,{name:"Assassin's Creed Odyssey: Omega Edition",game_type:0,version_parent:103054})).toBe(false);
});

it('refreshes verified saved releases independently of type and defers the wrong season', async()=>{
  const rows=['Resident Evil 3','Skyrim Special Edition','Persona 5 Royal','PUBG','Divinity: Original Sin 2 - Definitive Edition'].map((title,i)=>({title,igdb_id:i+1}));
  const rejected=new Map();
  const map=await collectRotationEvidence(rows,async()=>rows.map(({title,igdb_id},i)=>({
    name:i===3?'PUBG: Season 5':title.replace('Sin 2','Sin II'),id:igdb_id,game_type:[8,9,10,7,0][i],
  })),rejected);
  expect([...map.keys()]).toEqual([1,2,3,5]);
  expect(rejected.get(4)).toBe('edition');
});
it('continues only verified independent fields on provider drift',()=>{
  expect(reviewIgdb(2,'Portal',{id:2,name:'Portal Maze 2'})).toBe(true);
  expect(reviewIgdb(2,'Portal',{id:3,name:'Portal'})).toBe(true);
  const patch={igdb_rating:null,igdb_summary:null,igdb_id:3,cover_image:'x',steam_total_count:92,rawg_rating:3,release_date:null};
  Object.assign(patch,{last_enriched_at:'2027-01-02T08:00:00Z',enrichment_sources:['rawg','steam']});
  expect(independentObservations(patch)).toEqual({steam_total_count:92,rawg_rating:3});
});

it.each(['II','III','IV','V','VI','VII','VIII','IX','X'].map((numeral,i)=>[numeral,i+2]))('matches numeral %s in the same edition', (numeral,n)=>{
  expect(sameEdition('Title '+n+' Deluxe Edition',{name:'Title '+numeral+' Deluxe Edition',version_parent:2})).toBe(true);
  expect(sameEdition('Title '+n,{name:'Title '+numeral+' Deluxe Edition',version_parent:2})).toBe(false);
});
