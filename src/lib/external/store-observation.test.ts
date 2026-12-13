import { describe, expect, it } from 'vitest';
import { reconcileStoreObservation } from '../../../scripts/lib/reconcile-store-observation.mjs';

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
