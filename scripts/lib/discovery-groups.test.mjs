import test from 'node:test';
import assert from 'node:assert/strict';
import {family,member,companyLogo} from './discovery-groups.mjs';
test('relations use stable IDs, shared membership, parents, and exclude self',()=>{
  const a=family({id:1,dlcs:[1,2],expansions:[2,3],version_parent:4,ports:[5],
    collections:[{id:7,games:[1,2,3,3]}],franchises:[{id:7,games:[4,5]}]});
  assert.deepEqual(a.direct,[[2,'DLC'],[3,'Expansion'],[5,'Port'],[4,'Original edition']]);
  assert.deepEqual([...a.series],[['collections:7',[1,2,3]]]);
  assert.equal(member({id:2,name:'Example',themes:[{name:'Erotic'}]}),undefined);
  assert.equal(member({id:3,name:'Game',first_release_date:1704067200}).year,2024);
});
test('company logos require one exact developer credit',()=>{
  const company={name:'Studio',logo:{image_id:'abc123'}};
  const g={involved_companies:[{developer:false,company}]};
  assert.equal(companyLogo(g,'Studio'),null);
  g.involved_companies[0].developer=true;
  assert.equal(companyLogo(g,'Studio'),'abc123');
  assert.equal(companyLogo(g,'Studios'),null);
});
