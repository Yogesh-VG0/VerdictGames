import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeOrders,decodeOrders} from './genre-snapshot.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const games=['b','a'].map(id=>({id,slug:id,created_at:'2026-12-31T21:00:00.123456+00:00'}));
const rows=games.map((game,i)=>({...game,rank:null,ranking_score:85.1+i,created_at:'2027-01-01T02:30:00.123456+05:30'}));
const orders=[{genre:'action',count:2,rows},{genre:'indie',count:1,rows:rows.slice(1)}];
const seed=encodeOrders(games,orders);
test('genre replay preserves source ordering, repeated scores and fractional timestamps',()=>{
  assert.equal(digest(decodeOrders([...games].reverse(),seed,digest(orders))),digest(orders));
});
test('genre replay refuses changed rows, reordered results, ambiguous scores and incomplete envelopes',()=>{
  assert.throws(()=>decodeOrders([{...games[0],slug:'changed'},games[1]],seed,digest(orders)));
  assert.throws(()=>decodeOrders(games,seed,digest([...orders].reverse())));
  assert.throws(()=>decodeOrders(games,seed.slice(0,-12),digest(orders)));
  assert.throws(()=>encodeOrders(games,[...orders,{count:1,rows:[{...rows[0],ranking_score:1}]}]));
});
