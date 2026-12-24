import test from 'node:test';
import assert from 'node:assert/strict';
import {auditRemasterIdentity,auditEditionIdentity} from './remaster-identity-audit.mjs';

function fixture() {
  const title='Age of Empires III: Definitive Edition';
  const game={id:'game',slug:'aoe-iii-de',title,developer:'Forgotten Empires',release_date:'2020-10-15',
    release_status:null,platforms:['PC'],is_adult:false,withdrawn:false,rawg_id:499264,igdb_id:null,steam_app_id:933110};
  return {game,games:[game,{id:'original',igdb_id:299}],claims:['steam','rawg'].map((source_name,i)=>
      ({game_id:game.id,source_name,source_game_id:String([933110,499264][i])})),
    igdb:{external_games:[{id:2045536,uid:'933110',url:'https://store.steampowered.com/app/933110/',external_game_source:{name:'Steam'}}],id:55057,name:title,game_type:9,parent_game:299,first_release_date:1602720000,cover:{image_id:'co2fin'},
      platforms:[{id:6}],involved_companies:[
        {company:{name:'Forgotten Empires LLC'},developer:false},{company:{name:'Tantalus Media'},developer:true}]},
    external:{id:2045536,game:55057,uid:'933110',url:'https://store.steampowered.com/app/933110/'},
    steam:{app:933110,title,type:'game',ea:false,platforms:{windows:true},launch:{coming_soon:false,date:'Oct 15, 2020'},
      developers:['Forgotten Empires','Tantalus Media']}};
}

test('separate remaster accepts two independently corroborated developer credits without inheriting the original ID',()=>{
  const input=fixture(), before=structuredClone(input);
  const result=auditRemasterIdentity(input);
  assert.equal(result.candidate,true);
  assert.equal(result.igdb,55057);
  assert.equal(result.parentIgdbId,299);
  assert.deepEqual(input,before);
});

test('classification requires exact date, title, positive storefront, visibility, type and both developer credits',()=>{
  for(const [field,changes] of Object.entries({
    game:[{is_adult:true},{withdrawn:true},{igdb_id:299},{platforms:[]},{release_status:'early_access'},{release_date:null}],
    igdb:[{game_type:0},{game_type:8},{version_parent:299},{parent_game:null},{parent_game:55057},{cover:null},
      {first_release_date:1602720000+86400},{name:'Age of Empires III'},{involved_companies:[{developer:false,company:{name:'Tantalus Media'}}]}],
    external:[{id:0},{uid:'9331101'},{game:299},{url:null},{url:'https://store.steampowered.com/app/9331100/'},
      {url:'https://store.steampowered.com.example.com/app/933110/'}],
    steam:[{developers:['Forgotten Empires']},{developers:['Tantalus Media']},{ea:true},{app:42},{type:'dlc'},
      {launch:{coming_soon:false,date:'Oct 16, 2020'}}]
  })) for(const patch of changes) {
    const data=fixture();
    Object.assign(data[field],patch);
    assert.equal(auditRemasterIdentity(data).candidate,false,JSON.stringify(patch));
  }
});

test('missing, competing and alternate claims cannot qualify',()=>{
  for(const change of [d=>d.claims.pop(),d=>d.claims.shift(),
    d=>d.claims.push({game_id:'another',source_name:'igdb',source_game_id:'55057'}),
    d=>d.claims.push({game_id:'game',source_name:'igdb',source_game_id:'299'}),
    d=>d.games.push({id:'another',steam_app_id:933110}), d=>d.games.push({id:'another',igdb_id:55057})]) {
    const data=fixture();
    change(data);
    assert.equal(auditRemasterIdentity(data).candidate,false);
  }
});

test('only independently confirmed Steam DLC for this exact client can coexist with its identity',()=>{
  const x=fixture();
  x.igdb.external_games.push({id:2728631,uid:'2477660',url:'https://store.steampowered.com/app/2477660',external_game_source:{name:'Steam'}});
  assert.equal(auditRemasterIdentity(x).candidate,false);
  const dlc={app:2477660,type:'dlc',success:true,fullgame:{appid:'933110',name:x.game.title}};
  assert.equal(auditRemasterIdentity({...x,relatedStores:[dlc]}).candidate,true);
  for(const patch of [{success:false},{type:'game'},{fullgame:{appid:'999',name:x.game.title}},{fullgame:null}]){
    assert.equal(auditRemasterIdentity({...x,relatedStores:[{...dlc,...patch}]}).candidate,false);
  }
});

test('only a separately reviewed Steam game can qualify as a standalone edition',()=>{
  for(const [type,label] of [[4,'standalone expansion'],[8,'remake'],[10,'expanded game'],[11,'port']]) {
    const data=fixture();
    data.igdb.game_type=type;
    assert.equal(auditRemasterIdentity(data).candidate,false);
    assert.equal(auditEditionIdentity(data,type).kind,label);
    assert.equal(auditEditionIdentity(data,9).candidate,false);
    assert.equal(auditEditionIdentity(data).candidate,false);
    data.steam.type='dlc';
    assert.equal(auditEditionIdentity(data,type).candidate,false);
  }
});

test('DLC, add-ons, bundles, base games and unreviewed types cannot become independent edition claims',()=>{
  for(const type of [0,1,2,3,5,6,7,12,13,14,99,null,'8']) {
    const data=fixture();
    data.igdb.game_type=type;
    assert.equal(auditEditionIdentity(data,type).candidate,false);
  }
});
