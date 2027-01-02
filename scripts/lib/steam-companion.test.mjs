import assert from 'node:assert/strict';
import test from 'node:test';
import { automaticReviewReady } from '../check-maintenance-pressure.mjs';
import {selectReviewOwners} from '../refresh-steam-reviews.mjs';
import {legacySharedSteamKeys} from '../../src/lib/utils/steam-identity.mjs';

test('real companion checks host first, never opens PostgreSQL on unhealthy paging',async()=>{
  let calls=0;
  const env={SUPABASE_USAGE_READ_TOKEN:'local'};
  for (const paging of [async()=>false,async()=>undefined,async()=>{throw Error('unavailable')}]) {
    const value=await automaticReviewReady(()=>{},{
      env,paging,usage:async()=>{calls++;},probe:async()=>{calls++;},
    });
    assert.equal(value,false);
    assert.equal(calls,0);
  }
});

test('one bounded probe checks host and rolling allowance, transfer check stays fail-closed',async()=>{
  const order=[];
  let charged=0;
  const options={
    env:{SUPABASE_USAGE_READ_TOKEN:'local'},
    paging:async()=>{order.push('paging');return true;},
    usage:async()=>{order.push('usage');return {at:new Date().toISOString(),trailingDay:.042,used:4.1};},
    probe:async check=>{order.push('probe');return check(async()=>{order.push('allowance');return [{charged}]});}
  };
  assert.equal(await automaticReviewReady(()=>{},options),true);
  assert.deepEqual(order,['paging','usage','probe','allowance']);
  charged=4_000_000;
  assert.equal(await automaticReviewReady(()=>{},options),false);
  for(const usage of [async()=>null,async()=>({at:new Date().toISOString(),trailingDay:.046,used:4.1})]){
    assert.equal(await automaticReviewReady(()=>{},{...options,usage}),false);
  }
  assert.equal(await automaticReviewReady(()=>{},{...options,probe:async()=>false}),false);
});

test('bounded indexed ownership lookup skips stale owners, preserves due ordering and cap',async()=>{
  const games=Array.from({length:150},(_,i)=>({id:String(i),slug:'demo-'+i,steam_app_id:i+123}));
  const [slug,app]=legacySharedSteamKeys[0].split(':');
  const legacy={id:'excluded',slug,steam_app_id:Number(app)};
  for(const cap of [1,4,10,16]){
    for(const blocked of [0,1,6,32,150]){
      const sizes=[];
      const tx=async(parts,ids,apps,ignored)=>{
        sizes.push(ids.length);
        assert(ids.length<=16);
        assert.equal(ignored,legacySharedSteamKeys);
        assert.deepEqual(apps,ids.map(id=>Number(id)+123));
        assert.equal(parts.join('?').match(/LIMIT 2/g).length,2);
        return ids.filter(id=>Number(id)>=blocked).reverse().map(id=>({id}));
      };
      const result=await selectReviewOwners(tx,[legacy,...games],cap);
      assert.deepEqual(result.chosen,games.slice(blocked,blocked+cap));
      if(!blocked)assert.deepEqual(sizes,[cap]);
    }
  }
});

test('deferred sample attributes memory pressure without logging labels or changing the gate',async()=>{
  const {reviewPaging}=await import('./supabase-host-metrics.mjs');
  const logs=[];
  let t=1000;
  const result=await reviewPaging('never-log',{now:()=>t*1000,log:l=>logs.push(l),sleep:async()=>{t+=30;},
    read:async()=>[
      'node_time_seconds '+t,'node_vmstat_pswpin 0','node_vmstat_pswpout 0','node_vmstat_pgmajfault '+(t*40),
      'node_memory_MemAvailable_bytes{host="never-log"} 20','node_memory_MemTotal_bytes 100',
      'node_pressure_memory_stalled_seconds_total '+t/10,
    ].join('\n')});
  assert.equal(result,false);
  assert(!logs.join('').includes('never-log'));
  const context=JSON.parse(logs[0]).context;
  assert.equal(context.availablePct,20);
  assert.equal(context.swapFreePct,null);
  assert.equal(context.stalledPct,10);
});

test('review paging separates database activity and rejects ambiguous counters without extra queries',async()=>{
  const {reviewPaging}=await import('./supabase-host-metrics.mjs');
  let t=1000;
  const logs=[];
  const ok=await reviewPaging('fixture',{now:()=>t*1000,sleep:async()=>{t+=30;},log:x=>logs.push(x),
    read:async()=>['node_time_seconds '+t,'node_vmstat_pswpin 0','node_vmstat_pswpout 0','node_vmstat_pgmajfault 0',
      'pg_stat_database_blks_read{datname="other"} 777',
      'pg_stat_database_blks_read{datname="postgres",server="secret"} '+(t*2),
      'pg_stat_database_temp_bytes{datname="postgres"} '+(5000-t),
      'pg_stat_database_blks_hit{datname="postgres"} 5',
      'pg_stat_database_blks_hit{datname="postgres"} 4',
      'pg_stat_database_numbackends{datname="postgres"} 7'].join('\n')});
  assert.equal(ok,true);
  assert.equal(logs.length,2);
  assert(!logs.join('').includes('secret'));
  for(const line of logs){
    const {dbPerSecond,backends}=JSON.parse(line).context;
    assert.equal(dbPerSecond.blks_read,2);
    assert.equal(dbPerSecond.temp_bytes,null);
    assert.equal(dbPerSecond.blks_hit,null);
    assert.equal(dbPerSecond.tup_updated,null);
    assert.equal(backends,7);
  }
});

test('a transient paging spike recovers only after two new healthy samples',async()=>{
  const {reviewPaging}=await import('./supabase-host-metrics.mjs');
  const rates={normal:12,spike:59.16,reset:-1};
  for(const [sequence,expected,reads] of [
    [['spike','normal','normal'],true,4],
    [['normal','spike','normal','normal'],true,5],
    [['spike','normal','spike','normal','normal'],false,4],
    [['reset','normal','normal'],false,2],
  ]){
    let t=1000,faults=1000,index=-1;
    const order=[];
    const observed=[];
    const result=await automaticReviewReady(r=>observed.push(r),{
      env:{SUPABASE_METRICS_API_KEY:'fixture'},
      paging:(key,{observe})=>reviewPaging(key,{
        now:()=>t*1000,
        sleep:async()=>{t+=31;},
        read:async()=>{
          const interval=sequence[index++];
          order.push('metrics');
          if(interval==='reset')faults=0;
          else if(interval)faults+=Math.round(rates[interval]*31);
          return ['node_time_seconds '+t,'node_vmstat_pswpin 0','node_vmstat_pswpout 0','node_vmstat_pgmajfault '+faults].join('\n');
        },
        log:()=>{},
        observe,
      }),
      probe:async check=>{
        order.push('SQL');
        return check(async()=>[{charged:0}]);
      },
    });
    assert.equal(result,expected,sequence.join(','));
    assert.deepEqual(order,[...Array(reads).fill('metrics'),...(expected?['SQL']:[])]);
    if(expected){
      assert.equal(observed.filter(r=>r.majorFaultsPerSecond>39.71).length,1);
      assert.deepEqual(observed.slice(-2).map(r=>r.majorFaultsPerSecond),[12,12]);
    }
  }
});
