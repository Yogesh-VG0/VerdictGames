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