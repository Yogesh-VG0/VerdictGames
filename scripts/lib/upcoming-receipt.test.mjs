import test from 'node:test';
import assert from 'node:assert/strict';
import { upcomingReceipt } from './discovery-snapshot.mjs';

const snapshot = {complete:true,results:[{id:1,name:'Game',slug:'game',tba:true,released:null,
  added:1,ratings_count:1,rating:4,genres:null,tags:null,platforms:null}]};
const row = {observed:'1797756879865',digest:'b'.repeat(64),rows:1};
const read = (rows,body=snapshot) => {
  const sql = async (strings, data) => {
    assert.equal(data,body);
    assert.match(strings.join('?'),/payload=\?::jsonb/);
    assert.match(strings.join('?'),/interval '5 minutes'/);
    return rows;
  };
  sql.json = value => value;
  return upcomingReceipt(sql,body,row.observed);
};
test('upcoming cache receipt discloses counts, hash and source clock only', async () => {
  assert.deepEqual(await read([row]),{rows:1,payloadSha256:row.digest,
    fetchedAt:'2026-12-20T08:54:39.865Z',sourceExpiresAt:'2026-12-20T20:54:39.865Z'});
});
test('refuse absent, partial, ambiguous or replaced snapshots', async () => {
  for(const rows of [[],[row,row],[{...row,digest:'bad'}],[{...row,rows:2}],[{...row,observed:'1797756879866'}]])
    await assert.rejects(read(rows));
  await assert.rejects(read([row],{...snapshot,complete:false}));
});
