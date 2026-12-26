import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarCandidates, publishCalendarSnapshot} from './calendar-snapshot.mjs';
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
