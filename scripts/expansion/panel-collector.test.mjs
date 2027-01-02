import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {panelSchedule,enforcePanelTransport,collectSteamPanels,claimPanelWindow} from './panel-collector.mjs';

const day='2027-01-02';
const stamp=Date.parse(day+'T12:00:00Z');
const natural={VERDICT_COLLECT_STEAM_PANELS:'1',GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',
  GITHUB_WORKFLOW_REF:'Yogesh-VG0/VerdictGames/.github/workflows/discovery.yml@refs/heads/main',
  GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',GITHUB_EVENT_NAME:'schedule'};

test('only the configured discovery schedule and its authenticated fallback may collect',()=>{
  assert.equal(panelSchedule(natural,stamp),day);
  assert.equal(panelSchedule({...natural,GITHUB_RUN_ATTEMPT:'2'},stamp),null);
  assert.equal(panelSchedule({...natural,GITHUB_REF:'refs/heads/development'},stamp),null);
  const fallback={...natural,GITHUB_EVENT_NAME:'workflow_dispatch',FALLBACK_DAY:day,
    GITHUB_ACTOR_ID:'456',CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'456'};
  assert.equal(panelSchedule(fallback,stamp),day);
  assert.equal(panelSchedule({...fallback,GITHUB_ACTOR_ID:'123'},stamp),null);
  assert.equal(panelSchedule({...fallback,FALLBACK_DAY:'2027-01-01'},stamp),null);
});

test('request cap, exact app and redirect handling constrain the real transport',async()=>{
  const url='https://store.steampowered.com/api/appdetails?appids=620';
  const seen=[];
  const transport=enforcePanelTransport((input,init)=>{
    seen.push({input,redirect:init.redirect});
    return new Response(null,{status:302,headers:{location:'https://example.invalid'}});
  });
  await assert.rejects(transport.fetch(url),/denied/);
  transport.open(620);
  await assert.rejects(transport.fetch(url.replace('620','621')),/denied/);
  await assert.rejects(transport.fetch(url.replace('store.steampowered.com','example.invalid')),/denied/);
  for(let i=0;i<4;i++)await assert.rejects(transport.fetch(url,{redirect:'follow'}),/redirect denied/);
  await assert.rejects(transport.fetch(url),/request denied/);
  assert.equal(seen.length,4);
  assert(seen.every(call=>call.redirect==='manual'));
  transport.close();
  assert.equal(transport.attempted,4);
});

test('a durable daily claim advances the bounded fair cursor and excludes non-public games',async t=>{
  const require=createRequire(process.env.VERDICT_TEST_SQL_MODULE??import.meta.url);
  let PGlite;
  try{({PGlite}=require('@electric-sql/pglite'));}catch{
    t.skip('Disposable PostgreSQL fixture unavailable');return;
  }
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE TABLE discovery_groups(key text PRIMARY KEY,payload jsonb,saved_at timestamptz DEFAULT now());
    CREATE TABLE games(id uuid PRIMARY KEY,steam_app_id int,
      is_adult boolean DEFAULT false,is_provisional boolean DEFAULT false,explore_primary_safe boolean DEFAULT true);
    GRANT SELECT ON games TO anon;
    INSERT INTO games(id,steam_app_id)
      SELECT ('a0000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,i FROM generate_series(1,8) i;
    UPDATE games SET is_adult=true WHERE steam_app_id=1;
    UPDATE games SET is_provisional=true WHERE steam_app_id=2;
    UPDATE games SET explore_primary_safe=false WHERE steam_app_id=3;
  `);
  const sql={begin:(_mode,run)=>db.transaction(ctx=>run(async(q,...args)=>
      (await ctx.query(q.reduce((s,x,i)=>s+(i?'$'+i:'')+x,''),args)).rows))};
  const attempts=[];
  const transport=enforcePanelTransport(()=>new Response('fixture'));
  const publish=async(_sql,id,reserve)=>{
    const app=Number(id.split('-').at(-1));
    attempts.push(app);
    assert.equal((await reserve(id,app)).maxRequests,4);
    assert.equal(await reserve(id,app),null);
    await transport.fetch('https://store.steampowered.com/api/appdetails?appids='+app);
    if (app===5) throw Error('provider unavailable');
    return {status:'saved'};
  };
  const first=await collectSteamPanels({sql,publish,transport,day,clock:()=>stamp});
  assert.deepEqual(first,{status:'partial',selected:4,saved:3,recent:0,held:1,attempted:4});
  assert.deepEqual(attempts,[4,5,6,7]);
  assert.equal(await claimPanelWindow(sql,day),null);
  assert.deepEqual((await claimPanelWindow(sql,'2027-01-03')).map(id=>Number(id.split('-').at(-1))),[8]);
  assert.deepEqual((await claimPanelWindow(sql,'2027-01-04')).map(id=>Number(id.split('-').at(-1))),[4,5,6,7]);
});
