import { describe, expect, it } from 'vitest';
import { verifiedFreeGames, type FreeCandidate } from './free-games';

const today = '2026-12-30';
const game: FreeCandidate = {
  id:'1', title:'Fixture', slug:'fixture', cover_image:'', rawg_id:1, igdb_id:2, steam_app_id:123456,
  description:'', genres:['Action'], tags:[], platforms:['PC'], release_status:null, release_date:'2025-01-01',
  is_provisional:false, is_adult:false, is_free:true, monetization:'Free', price_current:0, steam_total_count:50,
  current_players:42, players_updated_at:'2026-12-28T12:00:00Z',
};
describe('saved free catalogue', () => {
  it('keeps all pages without duplicating a Steam offer', () => {
    const rows = Array.from({length:45},(_,i)=>({...game,id:String(i),slug:'game-'+i,title:'Game '+i,steam_app_id:2000000+i}));
    expect(verifiedFreeGames([...rows,...rows],today)).toHaveLength(45);
  });
  it('requires positive evidence for active permanent base-game access', () => {
    for (const patch of [{title:'Game Demo'},{title:'Game Trial'},{tags:['Free Weekend']},{release_status:'closed'},
      {current_players:0},{players_updated_at:'2023-01-01'}, {release_status:'delisted'}, {is_adult:true},
      {price_current:100}, {is_free:false}, {steam_app_id:null}, {is_provisional:true}, {release_date:'2027-02-01'}]) {
      expect(verifiedFreeGames([{...game,...patch}],today)).toEqual([]);
    }
  });
  it('binds free offers to the exact official store identity', () => {
    const riot = {...game,slug:'valorant',title:'Valorant',rawg_id:415171,igdb_id:126459,steam_app_id:null,
      current_players:null,price_current:null,is_free:false,monetization:'Paid'};
    expect(verifiedFreeGames([riot],today)[0]?.url).toBe('https://playvalorant.com/en-us/platform-selection/');
    expect(verifiedFreeGames([{...riot,igdb_id:1}],today)).toEqual([]);
  });
});
