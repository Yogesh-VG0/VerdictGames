import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarHealth, calendarCandidates, publishCalendarSnapshot} from './calendar-snapshot.mjs';
import {activeCalendarRows} from '../../src/lib/external/calendar-snapshot.mjs';
import {readIgdbStorefrontCohort} from './igdb-fallback.mjs';

const now = Date.parse('2026-12-17T12:00Z');
const date = (name, status = 'Full Release', day = now) => ({
  date: day / 1000, date_format: {format:'YYYYMMDD'}, status: {name:status},
  platform: {name}, release_region: {region:'Worldwide'},
});
const game = {id:90, name:'Example', slug:'example', game_type:0, cover:{image_id:'co1'},
  release_dates:[date('Nintendo Switch'), date('Nintendo Switch 2'), date('PC (Microsoft Windows)','Early Access')]};

test('keeps explicit worldwide platform milestones separate and compact', () => {
  const rows = calendarCandidates(null,[game],now);
  assert.deepEqual(rows.map(r=>[r.kind,r.platforms]),[
    ['full',['Nintendo Switch','Nintendo Switch 2']], ['early',['PC (Microsoft Windows)']],
  ]);
  assert.equal(rows[0].seen,now);
  assert.equal(rows[0].date,'2026-12-17');
  assert.equal('summary' in rows[0], false);
  assert.equal('releaseStatus' in rows[0], false);
  assert.throws(()=>calendarCandidates(null,[game,game],now));
  assert.throws(()=>calendarCandidates(null,Array(41).fill(game),now));
});

test('rejects regionless events, ambiguous dates, bad media, non-games, unsafe and conflicting records', () => {
  const pc = date('PC (Microsoft Windows)');
  for(const diff of [{release_dates:[{...pc,release_region:null}]},
    {release_dates:[{...pc,release_region:{region:'Japan'}}]}, {release_dates:[{...pc,status:null}]},
    {release_dates:[{...pc,date_format:{format:'YYYYMM'}}]}, {release_dates:[date('Xbox 360')]},
    {release_dates:[pc,date('PC (Microsoft Windows)','Full Release',now-86400000)]},
    {cover:{image_id:'../../wrong'}}, {game_type:1}, {name:'Example Demo'}, {name:'Example Season Pass'},
    {game_status:{status:'Cancelled'}}, {themes:[{name:'Erotic'}]}, {summary:'explicit sexual content'},
    {external_games:[{uid:'21',external_game_source:{name:'Steam'}}]}]) {
    assert.deepEqual(calendarCandidates(null,[{...game,...diff}],now), []);
  }
  assert.deepEqual(calendarCandidates(null,[game,{...game,id:91}],now), []);
});

test('new observations replace superseded dates and never refresh another item',()=>{
  const previous = {version:1,events:calendarCandidates(null,[game],now)};
  const unrelated = {...game,id:91,slug:'another',name:'Another'};
  const merged = calendarCandidates(previous,[unrelated],now+1000);
  assert.equal(merged.find(row => row.igdb===90).seen,now);
  assert.deepEqual(calendarCandidates(previous,[{...game,release_dates:[]}],now+1000),[]);
  assert.deepEqual(activeCalendarRows(previous,now+7*86400000+1),[]);
  assert.throws(()=>activeCalendarRows({version:1,events:[{...previous.events[0],slug:'?x'}]},now));
  assert.throws(()=>activeCalendarRows({version:1,events:Array(161).fill(previous.events[0])},now));
});

test('no scheduled writes by default, on a foreign slot or with stale evidence',async()=>{
  const observed=Date.now(), env={VERDICT_CALENDAR_EVENTS:'igdb-v1',AUTOMATIC_SLOT:'same'};
  for(const [context,slot,at] of [[{},'same',observed],[env,'other',observed],[env,'same',observed-610000]]) {
    await publishCalendarSnapshot({begin:assert.fail},[game],at,slot,context);
  }
});

test('only adds fields to the existing bounded request when enabled',async()=>{
  const before = process.env.VERDICT_CALENDAR_EVENTS;
  try {
    for (const enabled of [false,true]) {
      process.env.VERDICT_CALENDAR_EVENTS = enabled ? 'igdb-v1' : '';
      let calls=0;
      await readIgdbStorefrontCohort(async(endpoint,query)=>{
        calls++;
        assert.equal(endpoint,'games');
        assert.match(query,/limit 40;/);
        assert.equal(query.includes('release_dates.platform.name'),enabled);
        assert.equal(query.includes('release_dates.release_region.region'),enabled);
        return [];
      },now);
      assert.equal(calls,1);
    }
  } finally {
    if (before===undefined) delete process.env.VERDICT_CALENDAR_EVENTS;
    else process.env.VERDICT_CALENDAR_EVENTS=before;
  }
});

test('spare Calendar sweep rotates three weeks and never spends the storefront budget', async () => {
  const {readCalendarWindow} = await import('./calendar-snapshot.mjs');
  const start = Date.parse('2026-12-29T14:53Z');
  const windows = new Set();
  let calls = 0;
  for (let day = 0; day < 3; day++) {
    const at = start + day * 86400000;
    const slot = new Date(at).toISOString();
    const env = {AUTOMATIC_SLOT: slot, VERDICT_CALENDAR_EVENTS: 'igdb-v1'};
    const capacity = (url, attempts) => url === 'https://api.igdb.com' && attempts === 2;
    const query = async (endpoint, body) => {
      ++calls;
      assert.equal(endpoint, 'games');
      assert.match(body, /release_dates.release_region.region/);
      assert.match(body, /limit 40;$/);
      const [, lo, hi] = body.match(/first_release_date >= (\d+) & first_release_date < (\d+)/);
      assert.equal(hi-lo, 7*86400);
      windows.add(lo/86400 - Math.floor(at/86400000));
      return [{...game, first_release_date:Number(lo)}];
    };
    const result = await readCalendarWindow(slot, at+60000, capacity, query, env);
    assert.equal(result.games.length, 1);
    assert.equal(result.observed, at+60000);
    for (const diff of [{AUTOMATIC_SLOT:'other'}, {VERDICT_CALENDAR_EVENTS:''}])
      assert.equal(await readCalendarWindow(slot, at, capacity, query, {...env,...diff}), undefined);
    for (const t of [at-1, at+600000]) assert.equal(await readCalendarWindow(slot,t,capacity,query,env),undefined);
    assert.equal(await readCalendarWindow(slot,at,()=>false,query,env),undefined);
    const other = new Date(at-21600000).toISOString();
    assert.equal(await readCalendarWindow(other,at-21600000,capacity,query,{...env,AUTOMATIC_SLOT:other}),undefined);
    for (const wrong of [null, [game], [{first_release_date:0}], Array(41).fill(game)])
      await assert.rejects(readCalendarWindow(slot,at,capacity,async()=>wrong,env),/Invalid Calendar/);
  }
  assert.deepEqual(windows, new Set([0,7,14]));
  assert.equal(calls, 3);
});

test('monitor reads actual event freshness and distinguishes retained, empty and invalid feeds',()=>{
  const events=calendarCandidates(null,[game],now);
  const check=(events,age=0)=>calendarHealth({fetched_at:new Date(now).toISOString(),
    payload:{version:1,events,capped:false}},now+age);
  assert.deepEqual(check(events),{ageMinutes:0,active:2,observed:2,capped:false});
  assert.equal(check([]).active,0);
  assert.equal(check(events.map(row=>({...row,seen:now-60000}))).observed,0);
  assert.equal(check(events,36*3600000).active,2);
  assert.throws(()=>check(events,36*3600000+1));
  assert.throws(()=>check(events,-1));
  assert.throws(()=>check([{...events[0],seen:now+1}]));
  assert.throws(()=>check([{...events[0],cover:'http://invalid'}]));
  assert.throws(()=>calendarHealth(undefined,now));
});
