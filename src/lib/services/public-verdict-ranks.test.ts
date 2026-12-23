import { expect, it, vi } from 'vitest';
import { rankCohort, rankPrefix } from './public-verdict-ranks';
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }));
const day = '2026-12-22';
const games = Array.from({length:260}, (_,i) => ({
  id: 'a0000000-0000-4000-a000-' + String(i).padStart(12,'0'),
  title:'Game ' + i, slug:'game-' + i, release_date:'2021-10-01', release_status:'released',
  verdict_score:90, review_count:2000-i, cover_image:'cover', explore_primary_safe:true,
  platforms:i%2 ? ['PC'] : ['Xbox Series S/X'], steam_app_id: i+1, steam_total_count: 2000-i,
}));
it('retains global positions, canonical platforms and one winner per review pool', () => {
  const rows = games.map(row=>({...row}));
  rows[1].steam_app_id = 1;
  Object.assign(rows[2],{is_adult:true});
  Object.assign(rows[3],{is_provisional:true});
  Object.assign(rows[4],{release_date:'2027-01-01'});
  const result = rankPrefix(rows,[],day);
  expect(result).toHaveLength(250);
  expect(result[0]).toMatchObject({slug:'game-0',rank:1,platforms:['Xbox Series X|S']});
  expect(result[1]).toMatchObject({slug:'game-5',rank:2,platforms:['PC']});
  expect(result[249].slug).toBe('game-253');
});
it('rejects truncated, duplicated, misordered and unreviewed supplemental identities',()=>{
  expect(()=>rankPrefix(games.slice(0,249),[],day)).toThrow('Incomplete');
  expect(()=>rankPrefix([games[0],...games],[],day)).toThrow('Unstable');
  expect(()=>rankPrefix([...games].reverse(),[],day)).toThrow('Unstable');
  expect(()=>rankPrefix(games.slice(0,255),[games[259]],day)).toThrow('supplement');
});

it('keeps separate eligible editions in Home score order and excludes restricted or unproven releases',()=>{
  const rows=games.map(row=>({...row}));
  rows[1].steam_app_id=1;
  Object.assign(rows[2],{is_adult:true});
  Object.assign(rows[3],{is_provisional:true});
  Object.assign(rows[4],{release_date:'2027-01-01'});
  const {home,ranks}=rankCohort(rows,[],day);
  expect(home.map(row=>row.id)).toEqual([rows[0],rows[1],...rows.slice(5,28)].map(row=>row.id));
  expect(ranks[1].id).toBe(rows[5].id);
});

it('uses the same first page with a short Home prefix and refuses partial results',()=>{
  const home=rankCohort(games.slice(0,75),[],day,true).home;
  expect(home).toEqual(rankCohort(games,[],day).home);
  expect(()=>rankCohort(games.slice(0,24),[],day,true)).toThrow('Incomplete Home');
  expect(()=>rankPrefix(games.slice(0,75),[],day)).toThrow('Incomplete public ranking');
});
