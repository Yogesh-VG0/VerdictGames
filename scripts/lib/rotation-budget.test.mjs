import test from 'node:test';
import assert from 'node:assert/strict';
import {selectRotationWindow,collectRotationEvidence,rotationBudget,rotationRejectionCounts} from './rotation-budget.mjs';

const env={CATALOGUE_BUDGET_JOB:'re-enrich',CATALOGUE_ROTATION_CAPACITY:'v1',CATALOGUE_ROTATION_CLAIMED:'true',
  CATALOGUE_SOURCE_MUTATION_GUARD:'1',CATALOGUE_FOLLOWUP_CRON_ENABLED:'true',CATALOGUE_SCOPED_PUBLICATION_HOLD:'false',
  CATALOGUE_PUBLISHER_ENABLED:'true',AUTOMATIC_SLOT:'2026-12-17T06:47:00.000Z'};

test('only fresh claimed automatic enrichment slots with explicit headroom and no hold expand',()=>{
  const now=Date.parse(env.AUTOMATIC_SLOT);
  for(const key of Object.keys(env))assert.equal(rotationBudget({...env,[key]:''},now),null,key);
  assert.equal(rotationBudget({...env,CATALOGUE_SCOPED_PUBLICATION_HOLD:'true'},now),null);
  assert.equal(rotationBudget(env,now+31*60000),null);
  for(const hour of ['06','13','04']){
    const slot=env.AUTOMATIC_SLOT.replace('T06','T'+hour);
    const plan=rotationBudget({...env,AUTOMATIC_SLOT:slot},Date.parse(slot));
    if(hour==='04'){assert.equal(plan,null);continue;}
    // Model four priority repeats, 20% rotation failures and two
    // unresolved identities per slot. This is not a hosted success count.
    const slots=plan.games-4;
    assert.ok(2*Math.floor(slots*0.8)>=Math.ceil(8360/45));
    assert.ok(4*3+2*4+(slots-2)+2<=plan.rawg);
    assert.equal(plan.rawg*2*31,8680);
  }
});

test('IGDB rotation joins by requested identity with bounded batches and no guessed responses',async()=>{
  const games=Array.from({length:124},(_,i)=>({igdb_id:i+1}));
  const calls=[];
  const evidence=await collectRotationEvidence([...games,games[0],{}, {igdb_id:null}],async ids=>{
    calls.push(ids.length);
    return ids.filter(id=>id!==8).reverse().map(id=>({id,name:'Title '+id,game_type:0}));
  });
  assert.deepEqual(calls,[25,25,25,25,24]);
  assert.equal(evidence.size,123);
  assert.equal(evidence.has(8),false);
  assert.equal(evidence.get(26).name,'Title 26');
  const row={id:1,name:'Original'};
  for(const bad of [null,[{...row,id:500}],[row,row],[null],[{id:1}]]){
    await assert.rejects(collectRotationEvidence(games,async()=>bad),/Invalid IGDB/);
  }
});

test('only explicit IGDB base records enter the writer and rejection counts follow selected rows',async()=>{
  const games=Array.from({length:174},(_,i)=>({igdb_id:i+1}));
  const rejected=new Map();
  const types={1:9,3:'0',4:null,5:-1,6:false,7:undefined,61:8,62:1};
  let calls=0;
  const evidence=await collectRotationEvidence(games,async ids=>{
    calls++;
    return ids.filter(id=>id!==2).map(id=>({id,name:'Game '+id,
      game_type:Object.hasOwn(types,id)?types[id]:0}));
  },rejected);
  assert.equal(calls,7);
  assert.equal(evidence.size,165);
  for(const id of rejected.keys())assert.equal(evidence.has(id),false);
  const selected=selectRotationWindow(games,120,evidence);
  assert.deepEqual(selected.slice(0,60),games.slice(0,60));
  assert.equal(selected.length,120);
  assert.deepEqual(rotationRejectionCounts(selected,rejected),{nonbase:1,absent:1,unknown:5});
  assert.deepEqual(rotationRejectionCounts(games,rejected),{nonbase:3,absent:1,unknown:5});
});

import {finishRefresh,preserveCompactFields} from './rotation-budget.mjs';

test('compact writes cannot replace full timestamps or supplemental sources and URLs',()=>{
  const patch={score:90,screenshots:['weak'],last_enriched_at:'now',enrichment_sources:['rawg'],
    play_store_url:null,steam_url:'',wikipedia_excerpt:'partial',trailer_url:null};
  preserveCompactFields(patch);
  assert.deepEqual(patch,{score:90});
});

test('lost lease never advances a cursor or clears a replacement owner',async()=>{
  let owned=false;
  const writes=[];
  const sql={begin:fn=>fn(async (parts,...args)=>{
    if(parts[0].includes('public.games')){
      assert.match(parts.join('?'),/is_refreshing IS TRUE AND refresh_started_at=\?::timestamptz/);
      assert.deepEqual(args,['id','lease']);
      return owned?[{id:'id'}]:[];
    }
    writes.push('compact');
    return [{game_id:'id'}];
  })};
  const finish=(success,compact)=>finishRefresh(sql,'id','lease',success,42,compact,
    async(_,job,id,ok,days)=>writes.push([job,id,ok,days]));
  await assert.rejects(finish(true,true),/lease changed/);
  assert.deepEqual(writes,[]);
  owned=true;
  await finish(false,true);
  await finish(true,false);
  await finish(true,true);
  assert.deepEqual(writes,[['re-enrich','id',false,42],['re-enrich','id',true,42],['re-enrich','id',true,42],'compact']);
});

import {supplementalCohort,supplementalEvidence} from './rotation-budget.mjs';

test('oldest rotating rows receive full supplemental calls even under constant priority load',()=>{
  const rows = Array.from({length:124},(_,id)=>({id,last_enriched_at:new Date(10000-id),unmapped:id>=122}));
  const selected=supplementalCohort(rows.slice(0,4),rows.slice(4),{rawg:140});
  assert.deepEqual([...selected],[121,120,119,118]);
  assert.equal(124+3*2+2*selected.size+2,140);
  assert.deepEqual([...supplementalCohort(rows.slice(0,4),rows.slice(4,122),{rawg:140})],[121,120,119,118,117,116,3]);
});

test('compact observations fill only verified empty media and store fields',()=>{
  const data={id:4,screenshots:[{image_id:'sc12'}]};
  const observed=supplementalEvidence(data,{steam_appid:5,type:'game'},5);
  assert.deepEqual(observed,{galleryId:4,listingId:5});
  const screenshots=['https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc12.jpg'];
  for(const current of [{},{screenshots:['curated'],steam_url:'manual'}]){
    const patch={screenshots,steam_url:'ignored',last_enriched_at:'today'};
    preserveCompactFields(patch,observed,current);
    assert.deepEqual(patch,current.steam_url ? {} : {screenshots,steam_url:'https://store.steampowered.com/app/5'});
  }
  assert.deepEqual(supplementalEvidence({...data,screenshots:[{image_id:'../'}]},{steam_appid:6,type:'game'},5),
    {galleryId:null,listingId:null});
  assert.equal(supplementalEvidence(data,{steam_appid:5,type:'dlc'},5).listingId,null);
});

test('scarce supplemental calls target missing galleries while protecting oldest rows',()=>{
  const rows=Array.from({length:10},(_,i)=>({id:i+1,igdb_id:i+1,last_enriched_at:new Date(1000+i)}));
  const games=rows.map(({id})=>[id,{id,screenshots:id>8?[]:[{image_id:'ok'}]}]);
  for(const sequence of [games,[...games].reverse()]){
    assert.deepEqual([...supplementalCohort([],rows,{rawg:20},new Map(sequence))],[1,2,9,10]);
  }
});

import {completeRefreshEvidence} from './rotation-budget.mjs';

test('bounded and rotating full passes require consistent mapped provider evidence',()=>{
  const valid={rawg:{name:'Game',slug:'game'},mappedId:12,igdb:{id:12},appId:500,
    reviews:{total_positive:8,total_negative:2,total_reviews:10},previousTotal:9};
  assert.equal(completeRefreshEvidence(valid),true);
  for (const change of [{rawg:{}},{igdb:null},{igdb:{id:13}},{reviews:null},
    {reviews:{total_positive:8,total_reviews:10}},{reviews:{...valid.reviews,total_negative:1}},
    {reviews:{total_positive:0,total_negative:0,total_reviews:0}}])
    assert.equal(completeRefreshEvidence({...valid,...change}),false);
  assert.equal(completeRefreshEvidence({...valid,previousTotal:0,
    reviews:{total_positive:0,total_negative:0,total_reviews:0}}),true);
  assert.equal(completeRefreshEvidence({rawg:valid.rawg}),true);
});

test('extra full reads stay inside the slot even when identities are unmapped',()=>{
  const rows=Array.from({length:124},(_,id)=>({id,last_enriched_at:new Date(10000-id)}));
  for (let missing=0; missing<=4; missing++){
    const items=rows.map(row=>({...row,unmapped:row.id<missing}));
    const selected=supplementalCohort(items.slice(0,4),items.slice(4),{rawg:140});
    assert.ok(items.length + missing*3 + selected.size*2 + 2 <= 140);
    assert.equal(selected.size,Math.floor((140-items.length-missing*3-2)/2));
    assert.ok(selected.has(123));
  }
});

import {rotationGallery} from './rotation-budget.mjs';
import {selectLandscapeArtwork} from '../../src/lib/utils/artwork-policy.mjs';

test('a full verified gallery supplies all six slots and wins over RAWG screenshot fallback',async()=>{
  const screenshots=Array.from({length:6},(_,i)=>({image_id:'sc'+i,width:1920,height:1080}));
  const game={id:772,screenshots};
  const rawgScreenshots=['https://media.rawg.io/media/screenshots/abc/123.jpg'];
  const result=await rotationGallery(game,772,()=>assert.fail('unnecessary RAWG call'));
  assert.deepEqual(result,{screenshots:[],reusedGallery:true});
  const selected=selectLandscapeArtwork({igdb:game,rawgScreenshots});
  assert.ok(selected.includes('images.igdb.com'));
  assert.equal(selectLandscapeArtwork({igdb:game}),selected);
  assert.equal(supplementalEvidence(game,null,null).galleryId,772);
});

test('a partial, mismatched or unsuitable gallery requires exactly one fallback and propagates failure',async()=>{
  const shots=Array.from({length:6},(_,i)=>({image_id:'sc'+i,width:1280,height:720}));
  const exact={id:772,screenshots:shots};
  for (const candidate of [null,{}, {...exact,id:771},{...exact,cover:{image_id:'sc0'}},
    {...exact,screenshots:shots.slice(0,5)},...[
      {image_id:'../invalid'},{image_id:'sc1'},{height:0},{width:120},{width:undefined},{animated:true},
    ].map(change=>({...exact,screenshots:[{...shots[0],...change},...shots.slice(1)]}))]) {
    let calls=0;
    const response=[{image:'https://media.rawg.io/media/screenshots/abc/123.jpg'}];
    const result=await rotationGallery(candidate,772,async()=>{ calls++; return response; });
    assert.equal(calls,1);
    assert.deepEqual(result,{screenshots:response,reusedGallery:false});
  }
  await assert.rejects(rotationGallery(null,772,async()=>{throw Error('RAWG unavailable');}),/RAWG unavailable/);
});

test('full-only slots require a separate monthly reservation and retain the provider guard', async () => {
  const {refreshAdmission} = await import('./enrichment-capacity.mjs');
  const {rawgAllocation}=await import('./rawg-allocation.mjs');
  const config={...env,CATALOGUE_ROTATION_CAPACITY:'full-v2',CATALOGUE_ROTATION_RAWG_RESERVED:'15500',
    CATALOGUE_RAWG_SHARED_ALLOCATION:'19656',CATALOGUE_UPCOMING_CRON_ENABLED:'true',
    CATALOGUE_HOSTED_COMMUNITY_RANKINGS:'true',CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({
      from:'2026-12-01T00:00:00.000Z',schedules:rawgAllocation().schedules})};
  const now=Date.parse(config.AUTOMATIC_SLOT);
  for(const key of Object.keys(env)) assert.equal(rotationBudget({...config,[key]:''},now),null,key);
  assert.equal(rotationBudget({...config,CATALOGUE_SCOPED_PUBLICATION_HOLD:'true'},now),null);
  const plan=rotationBudget(config,now);
  assert.equal(plan.rawg*31*2,15500);
  const rows=Array.from({length:plan.games},(_,id)=>({id,unmapped:id===5}));
  const cohort=supplementalCohort(rows.slice(0,4),rows.slice(4),plan);
  assert.equal(cohort.size,plan.games);
  // Preserve every provider reservation, including the last incomplete tail.
  // Simulate a failure every twelfth row, one identity lookup per slot and
  // varying gallery availability. This is not a hosted throughput receipt.
  function pace(fallbackEvery) {
    let attempts=0, rotating=0;
    for(const row of rows){
      const decision=refreshAdmission({rotationEvidence:new Map(),attempts:3,compact:!cohort.has(row.id)},
        (url,count)=>!url.includes('rawg')||attempts+count<=plan.rawg);
      if(decision!=='run') continue;
      attempts+=2+Number(row.id%fallbackEvery===0)+Number(row.unmapped);
      if(row.id>=4 && row.id%12!==0) rotating++;
    }
    assert.ok(attempts<=plan.rawg);
    return rotating*2;
  }
  assert.equal(pace(5),192);
  assert.ok(pace(5)>=Math.ceil(8360/45));
  assert.equal(pace(3),180);
  assert.ok(pace(3)<Math.ceil(8360/45));
});

test('reserve cannot increase writes or displace the strict oldest half', () => {
  const pool=Array.from({length:170},(_,i)=>({id:i+1,igdb_id:i+1}));
  const evidence=new Map(pool.filter(row=>row.id%3).reverse().map(row=>[row.id,row]));
  const selected=selectRotationWindow(pool,120,evidence);
  assert.deepEqual(selected.slice(0,60),pool.slice(0,60));
  assert.deepEqual(selected.slice(60),pool.slice(60).filter(row=>row.id%3).slice(0,60));
  assert.equal(new Set(selected).size,120);
  assert.deepEqual(selectRotationWindow(pool,120,new Map()),pool.slice(0,120));
  assert.deepEqual(selectRotationWindow(pool.slice(0,3),120,evidence),pool.slice(0,3));
  assert.throws(()=>selectRotationWindow(pool,125,evidence));
  assert.deepEqual(selectRotationWindow(pool,3,new Map([[4,{id:7}]])),pool.slice(0,3));
});

test('at most two active stale Steam rows advance within the existing verified reserve',()=>{
  const rows = Array.from({length:12},(_,i)=>({igdb_id:i+1,steam_overdue:i>=8}));
  const proof = new Map(rows.map(row=>[row.igdb_id,{id:row.igdb_id}]));
  proof.delete(9);
  const ids=()=>selectRotationWindow(rows,8,proof).map(row=>row.igdb_id);
  assert.deepEqual(ids(),[1,2,3,4,10,11,5,6]);
  proof.set(10,{id:12});
  assert.deepEqual(ids(),[1,2,3,4,11,12,5,6]);
  assert.deepEqual(selectRotationWindow(rows,8,new Map()),rows.slice(0,8));
});

test('verified non-base observations free places without expanding the due window', () => {
  const pool=Array.from({length:170},(_,i)=>({igdb_id:i+1}));
  const rejected=new Map(pool.slice(0,25).map(row=>[row.igdb_id,'nonbase']));
  rejected.set(26,'absent');
  const evidence=new Map(pool.slice(26).map(row=>[row.igdb_id,{id:row.igdb_id}]));
  const selected=selectRotationWindow(pool,120,evidence,rejected);
  assert.deepEqual(selected,pool.slice(25,145));
  assert.equal(new Set(selected).size,120);
  assert.deepEqual(selectRotationWindow(pool,120,new Map(),rejected),pool.slice(0,120));
  assert.deepEqual(selectRotationWindow(pool.slice(0,120),120,evidence,rejected),pool.slice(0,120));
  // Returning to eligible status restores the oldest position.
  rejected.delete(1);
  evidence.set(1,{id:1});
  assert.equal(selectRotationWindow(pool,120,evidence,rejected)[0],pool[0]);
});

test('replaced non-base rows leave the due window so the reserve does not refill with them',async()=>{
  const {replacedRotationRows,deferReplacedRows}=await import('./rotation-budget.mjs');
  const run=async checkpoint=>{
    let queue=Array.from({length:6000},(_,i)=>({id:'g'+i,igdb_id:i+1,base:(i*7919)%100>=25}));
    const yields=[];
    for(let slot=0;slot<10;slot++) {
      const pool=queue.slice(0,170);
      const evidence=new Map(pool.filter(row=>row.base).map(row=>[row.igdb_id,{id:row.igdb_id}]));
      const rejected=new Map(pool.filter(row=>!row.base).map(row=>[row.igdb_id,'nonbase']));
      const picked=selectRotationWindow(pool,120,evidence,rejected);
      yields.push(picked.filter(row=>row.base).length);
      const gone=new Set(picked.map(row=>row.id));
      if(checkpoint) {
        const replaced=replacedRotationRows(pool,picked,rejected);
        assert.ok(replaced.every(row=>!gone.has(row.id) && !row.base));
        const sql={begin:fn=>fn(async(parts,ids)=>{
          if (!ids) return [];
          for (const id of ids) gone.add(id);
          return {count:ids.length};
        })};
        assert.equal(await deferReplacedRows(sql,replaced),replaced.length);
      }
      queue=queue.filter(row=>!gone.has(row.id));
    }
    return yields;
  };
  assert.ok((await run(false)).slice(2).every(n=>n<93));
  assert.ok((await run(true)).every(n=>n===120));
});

test('the checkpoint accepts only bounded, unique, confirmed non-base rows',async()=>{
  const {replacedRotationRows,deferReplacedRows}=await import('./rotation-budget.mjs');
  const rows=[1,2,3,4].map(n=>({id:'g'+n,igdb_id:n}));
  const rejected=new Map([[1,'nonbase'],[2,'absent'],[3,'unknown'],[4,'nonbase']]);
  assert.deepEqual(replacedRotationRows(rows,[rows[3]],rejected),[rows[0]]);
  const closed={begin:()=>assert.fail('unexpected transaction')};
  assert.equal(await deferReplacedRows(closed,[]),0);
  for(const bad of [[rows[0],rows[0]],[{}],[{id:'g1'}],[{id:'g1',igdb_id:-1}],
    [{id:'g1',igdb_id:1},{id:'g2',igdb_id:1}],Array.from({length:51},(_,i)=>({id:'x'+i,igdb_id:i+1}))])
    await assert.rejects(deferReplacedRows(closed,bad),/Invalid replaced/);
});

test('47 displaced rows use one bounded checkpoint and partial writes fail inside the transaction',async()=>{
  const {deferReplacedRows}=await import('./rotation-budget.mjs');
  const rows=Array.from({length:47},(_,i)=>({id:'g'+i,igdb_id:i+1}));
  const calls=[];
  const sql=count=>({begin:run=>run(async(parts,ids,igdb)=>{
    const statement=parts.join('?').trim();
    calls.push(statement);
    if (!ids) return [];
    assert.deepEqual(ids,rows.map(row=>row.id));
    assert.match(statement,/INSERT INTO public\.maintenance_item_due_state/);
    assert.deepEqual(igdb,rows.map(row=>row.igdb_id));
    assert.match(statement,/FROM unnest\(\?::uuid\[\], \?::bigint\[\]\)/);
    assert.match(statement,/LEAST\(10, maintenance_item_due_state.failures \+ 1\)/);
    assert.match(statement,/LEAST\(30, power\(2, maintenance_item_due_state.failures\)\)/);
    assert.doesNotMatch(statement,/UPDATE public\.games|FOR UPDATE|FOR SHARE/);
    return {count};
  })});
  assert.equal(await deferReplacedRows(sql(47),rows),47);
  assert.deepEqual(calls.slice(0,3),["SET LOCAL lock_timeout='200ms'","SET LOCAL statement_timeout='1200ms'","SET LOCAL transaction_timeout='4500ms'"]);
  assert.equal(calls.length,4);
  await assert.rejects(deferReplacedRows(sql(46),rows),/Incomplete non-base checkpoint/);
});

test('PostgreSQL batch retry dates match individual attempts and incomplete batches roll back',async t=>{
  const {createRequire}=await import('node:module');
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (error) {
    if (error.code!=='MODULE_NOT_FOUND') throw error;
    t.skip('Optional isolated PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const {deferReplacedRows}=await import('./rotation-budget.mjs');
  const {recordMaintenanceAttempt}=await import('./maintenance-due.mjs');
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE maintenance_item_due_state(job text,game_id uuid,
    next_attempt_at timestamptz,failures integer,PRIMARY KEY (job,game_id))`);
  const rows=Array.from({length:47},(_,n)=>({id:String(n+1).padStart(32,'0'),igdb_id:n+1}));
  await pg.exec(`CREATE SCHEMA catalogue_mutation;
    CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    CREATE TABLE games(id uuid PRIMARY KEY,igdb_id bigint,is_refreshing boolean DEFAULT false,
      is_adult boolean DEFAULT false,last_enriched_at timestamptz);
    INSERT INTO games(id,igdb_id) SELECT lpad(n::text,32,'0')::uuid,n FROM generate_series(1,47) n`);
  const sql={begin:fn=>pg.transaction(tx=>fn(async(parts,...values)=>{
    const text=parts.reduce((s,p,i)=>i?s+'$'+i+p:p,'');
    const result=await tx.query(text,values);
    return {count:result.affectedRows};
  }))};
  for (const [drift,reset] of [
    ['UPDATE games SET igdb_id=100 WHERE igdb_id=1','UPDATE games SET igdb_id=1 WHERE igdb_id=100'],
    ['UPDATE games SET is_refreshing=true WHERE igdb_id=1','UPDATE games SET is_refreshing=false'],
    ['UPDATE games SET is_adult=true WHERE igdb_id=1','UPDATE games SET is_adult=false'],
    ['UPDATE games SET last_enriched_at=now() WHERE igdb_id=1','UPDATE games SET last_enriched_at=null'],
    ['INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM games WHERE igdb_id=1',
      'DELETE FROM catalogue_mutation.scoped_withdrawal'],
  ]) {
    await pg.exec(drift);
    await assert.rejects(deferReplacedRows(sql,rows),/Incomplete non-base checkpoint/);
    assert.equal((await pg.query('SELECT * FROM maintenance_item_due_state')).rows.length,0);
    await pg.exec(reset);
  }
  for (let i=0;i<12;i++) {
    await pg.exec("UPDATE maintenance_item_due_state SET next_attempt_at=now()-interval '1 minute'");
    await sql.begin(async tx=>{
      await recordMaintenanceAttempt(tx,'reference',rows[0].id,false,1);
      assert.equal(await deferReplacedRows({begin:fn=>fn(tx)},rows),47);
    });
    const matched=await pg.query(`SELECT count(*)::int AS n FROM maintenance_item_due_state a
      JOIN maintenance_item_due_state b USING (next_attempt_at,failures)
      WHERE a.job='reference' AND b.job='re-enrich'`);
    assert.equal(matched.rows[0].n,47);
    await assert.rejects(deferReplacedRows(sql,rows),/Incomplete non-base checkpoint/);
  }
  await pg.exec(`UPDATE maintenance_item_due_state SET failures=2,next_attempt_at=now()-interval '1 minute';
    CREATE FUNCTION skip_one() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.game_id='00000000-0000-0000-0000-000000000001' THEN RETURN NULL; END IF;
      RETURN NEW; END $$;
    CREATE TRIGGER skip BEFORE UPDATE ON maintenance_item_due_state FOR EACH ROW EXECUTE FUNCTION skip_one()`);
  await assert.rejects(deferReplacedRows(sql,rows),/Incomplete non-base checkpoint/);
  const changed=await pg.query('SELECT 1 FROM maintenance_item_due_state WHERE failures<>2');
  assert.equal(changed.rows.length,0);
});

test('saturated 50-row reserve uses at most one additional cohort without expanding writes or checkpoints', async () => {
  const { extendRotationWindow, replacedRotationRows } = await import('./rotation-budget.mjs');
  const rows = Array.from({length:210}, (_,i)=>({id:i+1,igdb_id:i+1}));
  const first = rows.slice(0,170);
  const rejected = new Map(first.slice(1,77).map(r=>[r.id,'nonbase']));
  rejected.set(1,'absent');
  const evidence = new Map(first.slice(77).map(r=>[r.id,r]));
  const before = selectRotationWindow(first,120,evidence,rejected);
  const extend = (read,allowed=true) => extendRotationWindow(first,rows.slice(170),120,evidence,rejected,read,()=>allowed);
  assert.equal((await extend(()=>assert.fail(),false)).outcome,'capacity');
  for (const bad of [null,[{id:2,name:'wrong',game_type:0}], [{id:171,name:'A'},{id:171,name:'A'}]]) {
    const failed = await extend(()=>bad);
    assert.equal(failed.outcome,'unavailable');
    assert.deepEqual(failed.picked,before);
    assert.equal(evidence.size,93);
  }
  let calls=0;
  const result = await extend(ids=>{
    calls++;
    assert.equal(ids.length,25);
    return ids.slice(0,24).reverse().map(id=>({id,name:'G',game_type:id===173?2:0}));
  });
  assert.equal(calls,1);
  assert.equal(result.substituted,23);
  assert.equal(result.screened.length,195);
  assert.equal(new Set(result.picked.map(r=>r.id)).size,120);
  assert.deepEqual(result.picked.slice(-23),rows.slice(170,194).filter(r=>r.id!==173));
  assert.ok(result.picked.includes(rows[0]));
  assert.deepEqual(result.picked.filter(r=>r.id>76&&r.id<=170),before.filter(r=>r.id>76));
  assert.equal(replacedRotationRows(first,result.picked,rejected).slice(0,50).length,50);
  assert.equal(rejected.get(195),'absent');
  assert.equal(rejected.get(173),'nonbase');
  const unused = await extendRotationWindow(first,rows.slice(170),120,evidence,new Map(),()=>assert.fail(),()=>assert.fail());
  assert.equal(unused.outcome,'unused');
});
