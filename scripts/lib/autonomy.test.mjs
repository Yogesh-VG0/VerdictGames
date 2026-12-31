import test from 'node:test';
import assert from 'node:assert/strict';
import {intakeLimit,rankIntake} from './popular-intake.mjs';
import {actions,transitions,forecast,problems} from './autonomy.mjs';
import {allowance,fits} from './review-allowance.mjs';
import {inspectStorefrontReceipts} from './catalogue-receipts.mjs';

test('four scheduled slots admit at most ten and rank popularity without selecting a fixed slug',()=>{
  assert.deepEqual(['02','08','14','20','04'].map(h=>intakeLimit('2027-01-01T'+h+':53:00.000Z')),[3,2,3,2,0]);
  const games=[1,2,3,4].map(id=>({id,first_release_date:100,name:'Game '+id}));
  games[1].websites=[{url:'https://store.steampowered.com/app/83/'}];
  games[2].hypes=15;
  games[3].total_rating_count=120;
  assert.deepEqual(rankIntake([...games,games[0]],[{name:'Game 1',added:20}],[{appid:83}],102).map(r=>r.game.id),[4,2,1,3]);
});

test('a ranked slot only credits distinct sealed releases within its own capacity',()=>{
  const rows=[0,1,2,3].map(i=>{
    const generation=String(i).repeat(64);
    return {slot:'2027-01-01T02:53:00.000Z',ordinal:i,ranked:true,visible:true,game_id:i+1,
      reservation:generation,confirmation:generation,generation};
  });
  assert.deepEqual(inspectStorefrontReceipts([...rows,rows[1]]),{confirmed:3,invalid:2});
});
test('unavailable usage is unknown, one failure is quiet, a second opens and recovery closes',()=>{
  const ok={site:true,refresh:190,games:8400,database:235000000,undo:2500000,discovery:20,players:3,upcoming:6,coverage:12,intake:24};
  assert.deepEqual(problems(ok),[]);
  const failed={...ok,site:false,refresh:185,database:350000000,undo:26000000,discovery:37,players:7,
    coverage:25,upcoming:19,intake:73,key:true,keepalive:false};
  const first=transitions({},failed);
  assert.deepEqual(first.active,[]);
  const second=transitions(first,failed);
  assert.deepEqual(second.active.sort(),Object.keys(actions).filter(k=>!['cpu','telemetry'].includes(k)).sort());
  assert.deepEqual(transitions(second,{...ok,keepalive:true}).active,[]);
  const a={...ok,billing:{at:1,high:true}};
  const prev={...a,...transitions({},a)};
  assert.deepEqual(transitions(prev,a).active,[]);
  assert.deepEqual(transitions(prev,{...ok,billing:{at:2,high:true}}).active,['cpu']);
});
test('review reservations stop at the boundary and only accelerate after January 11',async()=>{
  const t=Date.parse('2027-01-11T23:59:59Z');
  assert.equal(allowance(t).cap,4);
  assert.equal(allowance(t+1000).cap,10);
  for(const [charged,allowed] of [[2100000,true],[2100001,false],[null,false]])
    assert.equal(await fits(async()=>[{charged}],t),allowed);
  assert.equal(forecast({a:150},{a:160},10).a.year,525);
});

import {reviewPaging} from './supabase-host-metrics.mjs';
import {confirmedRole} from './qualified-discovery-identity.mjs';

test('repeated provider samples never count; rates use actual source time and both intervals pass',async()=>{
  const sample=(t,n)=>`node_time_seconds{host="test"} ${t}\nnode_vmstat_pswpin ${n}\nnode_vmstat_pswpout 0\nnode_vmstat_pgmajfault ${n}\n`;
  const run=async samples=>{
    const logs=[];
    const result=await reviewPaging('fixture',{read:async()=>{
      const next=samples.shift();if(next instanceof Error)throw next;return next;
    },now:()=>clock*1000,sleep:async()=>{clock+=31;},log:x=>logs.push(x)});
    return {result,logs};
  };
  let clock=1037;
  const good=await run([sample(1000,0),sample(1068,2020),sample(1068,2020),sample(1128,3800)]);
  assert.equal(good.result,true);
  assert.equal(JSON.parse(good.logs[0]).rates.majorFaultsPerSecond,2020/68);
  assert.equal(good.logs.length,3);
  clock=1037;
  const bad=await run([sample(1000,0),sample(1068,2800)]);
  assert.equal(bad.result,false);
  assert.equal(JSON.parse(bad.logs[0]).limits.majorFaultsPerSecond,39.71);
  clock=1037;
  assert.equal((await run([sample(1000,0),sample(1068,100),sample(1098,3000)])).result,false);
  for(const error of [{name:'TimeoutError'},{status:403},{}]){
    const result=await run([Object.assign(Error('private'),error)]);
    assert.equal(result.result,false);
    assert.doesNotMatch(result.logs.join(''),/private/);
  }
});
test('multiple credits are compared by role, editions stay out, a single matching credit is insufficient',()=>{
  const game={involved_companies:['Alpha','Beta'].map(name=>({company:{name},developer:true}))};
  assert.equal(confirmedRole(game,{developers:['Beta','Alpha LLC']},'developer'),true);
  assert.equal(confirmedRole(game,{developers:['Alpha'],publishers:['Beta']},'developer'),false);
  const child={id:3,name:'Example',first_release_date:100};
  assert.deepEqual(rankIntake([{...child,parent_game:4},{...child,id:5,version_parent:1}],[],[],110),[]);
});

import {prepareIgdbStorefrontIdentity} from './qualified-discovery-identity.mjs';
import {readDiscoveryReadiness} from './vercel-discovery-readiness.mjs';
import {heldIntake,isHeld} from './steam-intake-policy.mjs';
import {reviewLines} from './steam-week.mjs';

test('automatic Steam intake requires exact ownership, title, full dates and a role in common',async()=>{
  const date=Date.parse('2026-12-03')/1000;
  const game={id:90421,slug:'fixture-quest',game_type:0,name:'Fixture Quest',first_release_date:date,
    release_dates:[{date,date_format:{format:'YYYYMMDD'},status:{name:'Full Release'}}],
    summary:'A dated storefront fixture.',platforms:[{name:'PC (Microsoft Windows)'}],
    screenshots:[{image_id:'sc123',width:1920,height:1080}],cover:{image_id:'co123'},
    involved_companies:[{developer:true,company:{name:'Alpha'}},{publisher:true,company:{name:'Beta'}}],
    websites:[{url:'https://store.steampowered.com/app/23560/'}]};
  const steam={steam_appid:23560,type:'game',platforms:{windows:true},name:game.name,
    developers:['Alpha Co., Ltd.'],publishers:['Other'],genres:[],content_descriptors:{ids:[]},
    release_date:{date:'Dec 2, 2026',coming_soon:false}};
  let evidence;
  const attempt=(s={},g={},others=[],found=false)=>{
    const candidate={...game,...g};
    const sql={begin:async(_,fn)=>fn(Object.assign(async()=>[{found}],{json:v=>v}))};
    return prepareIgdbStorefrontIdentity(sql,candidate,{pool:[candidate,...others],now:new Date('2026-12-31'),
      readStore:async()=>({...steam,...s}),onEvidence:x=>{evidence=x;},hasCapacity:()=>true});
  };
  const proof=await attempt();
  assert.equal(proof.record.release_date,'2026-12-03');
  assert.equal(evidence.steamDate,'2026-12-02');
  assert.deepEqual(evidence.companies.publisher.unmatchedSteam,['Other']);
  assert.deepEqual(evidence.companies.publisher.unmatchedIgdb,['Beta']);
  assert.ok(await attempt({developers:['Other'],publishers:['Beta S.L.']}));
  for(const bad of [{steam_appid:123},{name:'Different'},{release_date:{date:'Dec 1, 2026',coming_soon:false}},
    {developers:['Beta'],publishers:['Alpha']},{genres:[{id:70}]},{content_descriptors:{ids:[3]}},{fullgame:{appid:14}}])
    assert.equal(await attempt(bad),null);
  for(const bad of [{version_parent:2},{parent_game:3},{game_status:{status:'Early Access'}},{id:343335}])
    assert.equal(await attempt({},bad),null);
  assert.equal(await attempt({}, {},[{...game,id:8,version_parent:9}]),null);
  assert.equal(await attempt({}, {},[{id:8,external_games:[{uid:'23560',external_game_source:{name:'Steam'}}]}]),null);
  assert.equal(await attempt({}, {},[],true),null);
  const tx=async strings=>{
    const query=strings.join('?');
    if(query.includes('pg_get_functiondef'))return [{owner:'catalogue_discovery_materializer',operator:true,restricted:true,api:false}];
    if(query.includes('AS proof'))return [{proof,clock:new Date(),finished_at:new Date()}];
    assert.match(query,/scoped_withdrawal WHERE game_id=/);
    return [{frozen:true,allowed:true,collision:true}];
  };
  tx.unsafe=()=>({simple:async()=>{}});
  await assert.rejects(readDiscoveryReadiness({begin:(_,fn)=>fn(tx)},'withdrawn'),/withdrawal/);
});

test('January report separates passed, deferred and absent observations and includes the seven holds',()=>{
  const slot='2027-01-01T03:13:00.000Z';
  const lines=reviewLines([{reviews:[
    {slot,status:'success',written:4,evidence:{ready:true,rates:[[3,1,2],[1,1,1]]}},
    {slot,evidence:{ready:false,rates:[[15,3,70]]}},{slot,status:'deferred'},{slot,status:'error'},{slot}
  ]}]).join('\n');
  assert.match(lines,/passed 1, deferred 2, failed 1, unknown 1/);
  assert.match(lines,/15.00 \/ 3.00 \/ 70.00/);
  assert.deepEqual(heldIntake.map(r=>r[0]),[6,20,36,41,44,46,50]);
  for(const [,id,name] of heldIntake){assert.ok(isHeld(id));assert.ok(lines.includes(name));}
});
