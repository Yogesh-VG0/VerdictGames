import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pilotObserver, readPilotTelemetry } from './pilot-telemetry.mjs';

const now=Date.parse('2026-12-27T13:33:00Z');
const identity={account:'1'.repeat(32), token:'fixture'};
const reading=(time,p99=4000)=>({dimensions:{datetimeFiveMinutes:new Date(time).toISOString()},
  sum:{requests:105,errors:0},quantiles:{cpuTimeP99:p99}});
function fixture(live=false) {
  const data={
    ledger:live ? [reading(now-3000)] : Array.from({length:6},(_,i)=>reading(now-480000-i*300000)),
    traffic:[{sum:{requests:16545,errors:0}}],db:[{sum:{rowsRead:180059}}],
    ...(live ? {pilot:[reading(now-4000)]} : {}),
  };
  const body={data:{viewer:{accounts:[data]}}};
  let query;
  const send=async (url,init)=>{
    assert.equal(url,'https://api.cloudflare.com/client/v4/graphql');
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    assert.equal(init.cache,'no-store');
    assert.equal(init.method,'POST');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.headers.Authorization,'Bearer fixture');
    query=JSON.parse(init.body).query;
    assert.doesNotMatch(query,/fixture|mutation/);
    assert.match(query,/scriptName:"verdictgames-withdrawal-ledger-rehearsal"/);
    return Response.json(body);
  };
  return {data,body,send,query:()=>query,run:(args={},clock=()=>now)=>readPilotTelemetry(
    {...identity,...(live?{startsAt:now-11500}:{}),...args},send,clock)};
}

test('preflight considers each closed interval and never returns a live observation',async()=>{
  const f=fixture();
  f.data.ledger[3].quantiles.cpuTimeP99=8901;
  const result=await f.run();
  assert.equal(result.hold,'cpu');
  assert.equal(result.ledgerP99Us,8901);
  assert.equal(result.at,undefined);
  assert.match(f.query(),/datetime_geq:"2026-12-27T13:00:00Z",datetime_lt:"2026-12-27T13:30:00Z"/);
  assert.doesNotMatch(f.query(),/catalogue-pilot/);
  f.data.ledger[3].quantiles.cpuTimeP99=6000;
  assert.equal((await f.run()).hold,null);
  f.data.db[0].sum.rowsRead=3500000;
  assert.equal((await f.run()).hold,'budget');
  f.data.ledger[1].sum.errors=1;
  assert.equal((await f.run()).hold,'unhealthy');
});

test('refuse gaps, duplicated intervals, malformed counters, partial GraphQL data and clock drift',async()=>{
  for(const change of [
    f=>f.data.ledger.pop(), f=>f.data.ledger[1]=f.data.ledger[0],
    f=>f.data.db=[], f=>f.data.ledger[2].sum.requests=0, f=>f.data.traffic[0].sum.requests=null,
    f=>f.data.ledger[2].quantiles.cpuTimeP99=0, f=>f.body.errors=[{message:'unavailable'}],
    f=>f.body.data.viewer.accounts.push(f.data),
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(f.run());
  }
  for(const delta of [-1,5100]){
    const times=[now,now+delta];
    await assert.rejects(fixture().run({},()=>times.shift()),/Stale/);
  }
});

test('live query excludes all observations before the window and requires both Workers',async()=>{
  const f=fixture(true);
  assert.deepEqual(await f.run(),{requests:16545,rowsRead:180059,at:now,ledgerP99Us:4000,pilotP99Us:4000,errors:0});
  assert.match(f.query(),/scriptName:"verdictgames-catalogue-pilot",datetime_geq:"2026-12-27T13:32:49Z"/);
  await f.run({startsAt:now-120000});
  assert.match(f.query(),/datetime_geq:"2026-12-27T13:32:30Z"/);
  f.data.pilot=[];
  await assert.rejects(f.run(),/Missing/);
  for(const startsAt of [now,now-900000,now-100]) await assert.rejects(f.run({startsAt}));
});

test('supervisor keeps the oldest observation and cannot erase either source of errors',async()=>{
  const f=fixture(true);
  f.data.ledger[0].sum.errors=1;
  f.data.pilot[0].quantiles.cpuTimeP99=9100;
  const state={at:now-4000,errors:2,requests:0,pilotP99Us:10,accessDenied:false};
  const observe=pilotObserver(identity,{startsAt:now-60000,endsAt:now+60000},()=>state,f.send,()=>now);
  const sample=await observe(new AbortController().signal);
  assert.equal(sample.errors,3);
  assert.equal(sample.accessDenied,false);
  assert.equal(sample.pilotP99Us,9100);
  assert.equal(sample.requests,16545);
  assert.equal(sample.at,state.at);
  state.at=now+1;
  await assert.rejects(observe(),/Invalid control/);
  assert.throws(()=>pilotObserver(identity,{startsAt:0,endsAt:900001},()=>state),/Invalid pilot/);
});

test('a read error cannot yield a passing preflight',async()=>{
  await assert.rejects(readPilotTelemetry(identity,async()=>new Response(null,{status:403})),/request failed/);
  await assert.rejects(readPilotTelemetry({...identity,account:'invalid'},()=>assert.fail()),/identity/);
});
