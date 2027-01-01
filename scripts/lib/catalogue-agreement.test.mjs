import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogueAgreement} from './catalogue-agreement.mjs';
test('checks the exact IGDB game, alternative title, date and credited role',()=>{
 const row={igdb_id:7,title:'Race™!',release_date:'2020-02-01',developer:'One Co., Ltd.'};
 const source={id:7,name:'Racing',alternative_names:[{name:'Race'}],first_release_date:Date.parse(row.release_date)/1000,involved_companies:[{company:{name:'One'},developer:true}]};
 assert.equal(catalogueAgreement(row,source),null);
 assert.equal(catalogueAgreement(row,{...source,first_release_date:null}),null);
 assert.equal(catalogueAgreement(row,{...source,involved_companies:[]}),null);
 assert.equal(catalogueAgreement(row,{...source,name:'Race Ultimate Edition'}),'edition');
 assert.equal(catalogueAgreement(row,{...source,game_type:{type:'DLC'}}),'edition');
 for(const [key,change] of Object.entries({id:{id:8},name:{alternative_names:[]},'year-or-company':{first_release_date:source.first_release_date+366*86400,involved_companies:[{publisher:true,company:{name:'One'}}]}}))assert.equal(catalogueAgreement(row,{...source,...change}),key);
});
