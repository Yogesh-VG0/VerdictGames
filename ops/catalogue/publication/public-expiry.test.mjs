import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPublicExpiry} from '../../../scripts/public-expiry.mjs';
const before=Date.parse('2026-12-19T23:50:00Z');
const deadline=before+180*60000;
test('quota rejection stops the hourly probe before the second request',async()=>{
  let calls=0;
  const failures=await checkPublicExpiry({send:async(url,options)=>{
    calls++;
    assert.equal(options.headers['User-Agent'],'VerdictGames-Expiry/1.0');
    return new Response(null,{status:429});
  }});
  assert.equal(calls,1);
  assert.match(failures[0],/429/);
});
function probe(now,overrides={}){
  return checkPublicExpiry({clock:()=>now,send:async (url,options)=>{
    assert.equal(options.redirect,'manual');
    const keys=url.endsWith('/')?['runtime','pages']:['catalogue'];
    const headers=new Headers({'content-type':'text/html; charset=utf-8'});
    for(const k of keys)headers.set('x-verdict-'+k+'-until',String(overrides[k]??deadline));
    return new Response('ok',{headers});
  }});
}
test('public expiry distinguishes application and catalogue horizons through UTC midnight',async()=>{
  assert.deepEqual(await probe(before),[]);
  for(const kind of ['pages','catalogue','runtime']){
    for(const value of ['bad',before,before+150*60000]){
      const failures=await probe(before,{[kind]:value});
      assert.equal(failures.length,1);
      assert.ok(failures[0].startsWith(kind));
    }
  }
  assert.equal((await probe(before+30*60000)).length,3);
});
test('a failed homepage does not hide a broken signed document',async()=>{
  const failures=await checkPublicExpiry({send:async url=>{
    if(url.endsWith('/'))throw Error('unavailable');
    return new Response(null,{status:503});
  }});
  assert.equal(failures.length,2);
});

test('the independent expiry probe runs on native and authorized external hourly slots',async()=>{
  const {readFileSync}=await import('node:fs');
  const yaml=readFileSync(new URL('../../../.github/workflows/scheduled-maintenance.yml',import.meta.url),'utf8');
  const job=yaml.split('  public-expiry:')[1].split('  igdb-evidence:')[0];
  for(const check of ["github.event_name == 'schedule'","github.event.inputs.mode == 'external_cron'",
    "github.actor_id == vars.CATALOGUE_EXTERNAL_CRON_ACTOR_ID","':13:'","':17:'","node scripts/public-expiry.mjs"])
    assert.ok(job.includes(check),check);
  // The only credential in this job authenticates anonymous health GETs.
  // It is scoped to the individual probe steps, never checkout or setup.
  const binding = '          VERDICT_HEALTH_KEY: ${{ secrets.VERDICT_HEALTH_KEY }}';
  assert.equal(job.split(binding).length, 3);
  assert.doesNotMatch(job.replaceAll(binding, ''), /needs:|secrets\b|PUBLISHER_ENABLED/);
  assert.ok(job.indexOf(binding) > job.indexOf('- id: sample'));
});

test('only validated live deadlines enter the scheduler log',async()=>{
  const observations=[];
  const failures=await checkPublicExpiry({clock:()=>before,observe:(...args)=>observations.push(args),
    send:async()=>new Response(null,{headers:{'content-type':'text/html',
      'x-verdict-pages-until':String(deadline),'x-verdict-runtime-until':'::warning::invalid'}})});
  assert.equal(failures.length,2);
  assert.deepEqual(observations,[['pages',new Date(deadline).toISOString(),180*60000]]);
});
test('independent hourly samples bind populated home and signed identity without a third request',async()=>{
  for(const populated of [true,false]){
    const receipts=[];
    let calls=0;
    const failures=await checkPublicExpiry({clock:()=>before,receipt:sample=>receipts.push(sample),send:async url=>{
      calls++;
      const html=['one','two','three'].map(id=>'<a href="/game/'+id+'">link</a>').join('');
      return url.endsWith('/')?new Response(populated?html:'<script>'+html+'</script>',{headers:{
        'content-type':'text/html','x-verdict-pages-until':String(deadline),'x-verdict-runtime-until':String(deadline),
        'x-verdict-application-build':'b'.repeat(64),'x-verdict-generation':'a'.repeat(64)
      }}):new Response('game',{headers:{'content-type':'text/html','x-verdict-catalogue-until':String(deadline),
        'x-verdict-generation':'a'.repeat(64)}});
    }});
    assert.equal(calls,2);
    assert.equal(failures.length,populated?0:1);
    if(!populated) assert.match(failures[0],/distinct game links/);
    assert.equal(receipts.length,populated?1:0);
    if(populated) assert.deepEqual(receipts[0],{games:3,at:before,pages:deadline,catalogue:deadline,runtime:deadline,
      build:'b'.repeat(64),generation:'a'.repeat(64)});
  }
});
test('separate failed identity checks without logging response content or retrying',async()=>{
  const failures=await checkPublicExpiry({clock:()=>before,receipt:()=>assert.fail('invalid sample'),
    send:async()=>new Response('<a href="/game/demo">private</a>',{headers:{
      'content-type':'text/html','x-verdict-pages-until':String(deadline+1000),
      'x-verdict-runtime-until':String(deadline+1000),'x-verdict-catalogue-until':String(deadline),
      'x-verdict-application-build':'private','x-verdict-generation':'::warning::invalid'
    }})});
  assert.deepEqual(failures,['build digest missing or invalid','generation digest missing or invalid',
    'homepage has fewer than three distinct game links','page validity exceeds catalogue validity']);
});

test('does not credit a mixed-generation observation during a handoff',async()=>{
  const failures=await checkPublicExpiry({clock:()=>before,receipt:()=>assert.fail('mixed delivery'),
    send:async url=>new Response('<a href="/game/a"><a href="/game/b"><a href="/game/c">',{headers:{
      'content-type':'text/html','x-verdict-pages-until':String(deadline),'x-verdict-runtime-until':String(deadline),
      'x-verdict-catalogue-until':String(deadline),'x-verdict-application-build':'b'.repeat(64),
      'x-verdict-generation':(url.endsWith('/')?'a':'b').repeat(64)}})});
  assert.deepEqual(failures,['homepage and game generation missing or inconsistent']);
});
