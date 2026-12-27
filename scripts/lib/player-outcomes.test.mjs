import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectPlayerResults, readPlayerObservation } from './steam-player-batch.mjs';

test('one request per attempt, with zero distinct from a missing observation', async () => {
  let calls = 0;
  const observe = response => readPlayerObservation('fixture', async (url, {signal}) => {
    calls++;
    assert.equal(url, 'fixture');
    assert.ok(signal instanceof AbortSignal);
    return {ok:true, json: async () => ({response})};
  });
  assert.deepEqual(await observe({result:1,player_count:0}),{players:0});
  assert.deepEqual(await observe({result:1,player_count:4}),{players:4});
  for (const value of [undefined, {result:2,player_count:0}, {result:1,player_count:-1}]) {
    assert.deepEqual(await observe(value),{reason:'invalidObservation'});
  }
  assert.equal(calls,5);
});

test('receipts exclude upstream messages, URLs and body contents', async () => {
  for (const [status, reason] of [[429,'rateLimited'],[503,'upstream'],[403,'http']]) {
    assert.deepEqual(await readPlayerObservation('fixture', async () => ({ok:false,status})),{reason});
  }
  for (const [error,reason] of [[new SyntaxError('private'),'invalidJson'],
    [new DOMException('private','TimeoutError'),'timeout'],[new Error('private'),'transport']]) {
    assert.deepEqual(await readPlayerObservation('fixture',async () => { throw error; }), {reason});
  }
});

test('one failing request may leave multiple rows without evidence', () => {
  const evidence = { requests:0, observed:0, missingRows:0, failures:{} };
  const groups = [{appId:1,rows:[{id:'a'},{id:'b'}]}, {appId:2,rows:[{id:'c'}]}];
  assert.deepEqual(collectPlayerResults(groups,[{reason:'timeout'},{players:0}],evidence),
    [{id:'c',appId:2,players:0}]);
  assert.deepEqual(evidence,{requests:2,observed:1,missingRows:2,failures:{timeout:1}});
  assert.deepEqual(collectPlayerResults(groups,[{players:5},{reason:'timeout'}],evidence),
    [{id:'a',appId:1,players:5},{id:'b',appId:1,players:5}]);
  assert.deepEqual(evidence,{requests:4,observed:2,missingRows:3,failures:{timeout:2}});
});
