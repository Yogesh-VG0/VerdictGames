import test from 'node:test';
import assert from 'node:assert/strict';
import {allowed,journey,panelValid,validRedirect} from './journey.mjs';

test('only approved public targets, anonymous reads and first-party API traffic',async()=>{
  const base='http://127.0.0.1:8797';
  assert.ok(allowed(base,base+'/game/stardew-valley','GET','document'));
  assert.ok(allowed(base,'https://images.igdb.com/logo.png','GET','image'));
  assert.ok(!allowed(base,'https://images.igdb.com.attacker.test/logo.png','GET','image'));
  assert.ok(!allowed(base,'https://images.igdb.com/logo.png','GET','script'));
  assert.ok(!allowed(base,base+'/api/reviews','POST','fetch'));
  assert.ok(!allowed(base,'http://user@127.0.0.1:8797/','GET','document'));
  await assert.rejects(journey({base:'https://unknown.example',engine:'chromium',theme:'dark',width:360}),/Invalid configuration/);
  assert.ok(validRedirect(308,'https://www.verdict.games/'));
  assert.ok(!validRedirect(302,'https://www.verdict.games/'));
  assert.ok(!validRedirect(308,'https://www.verdict.games.evil.test/'));
});
test('require actual Steam contents and current evidence',()=>{
  const ok=(kind,data)=>panelValid(kind,{success:true,data:{steamAppId:413150,...data}});
  const item={name:'Example',icon:'https://shared.akamai.steamstatic.com/images/apps/413150/a.png',globalUnlockPercent:0};
  const achievements=Array(15).fill(item);
  assert.ok(ok('achievements',{achievements}));
  assert.ok(!ok('achievements',{achievements,steamAppId:123}));
  for(const value of [null,'',-1,101,NaN]){
    assert.ok(!ok('achievements',{achievements:[...achievements,{...item,globalUnlockPercent:value}]}));
  }
  assert.ok(!ok('news',{news:[]}));
  assert.ok(!ok('system-requirements',{requirements:null}));
  assert.ok(!ok('steam-reviews',{reviews:[{reviewText:'example'}],cache:{isStale:true}}));
  assert.ok(ok('steam-reviews',{reviews:[{reviewText:'example'}],cache:{isStale:false}}));
  assert.ok(ok('reviews',{items:[],total:0,page:1}));
  assert.ok(!ok('related',Array(4).fill({title:'Duplicate',slug:'duplicate'})));
  assert.ok(panelValid('related',{success:true,data:['a','b','c','d'].map(slug=>({slug,title:slug}))}));
});
