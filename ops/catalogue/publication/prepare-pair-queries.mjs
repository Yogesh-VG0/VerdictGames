import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {decodeOrders} from './genre-snapshot.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const pin=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ordersPin='6a7ade952530cf0685ddf042f2322540ce3bb70b30e11cf6441c68827c4b126f';

export async function preparePairQueries({draft,projection,encoded,esbuildModule}){
  const {build}=await import(pathToFileURL(esbuildModule).href);
  const contents=`export {buildPrivateQueries} from './ops/catalogue/publication/build-private-queries.mjs';
    export {prepareOwnerCards} from './ops/catalogue/publication/prepare-owner-cards.mjs';`;
  const result=await build({stdin:{resolveDir:process.cwd(),contents},platform:'node',
    format:'esm',bundle:true,write:false,minify:true,external:['node:*','cloudflare:workers']});
  const {buildPrivateQueries,prepareOwnerCards}=await import('data:text/javascript;base64,'+
    Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const {candidate,release}=draft;
  const revision=digest(projection),epoch=candidate.successor.epoch;
  assert.equal(revision,candidate.source.projectionSha256);
  const allowed=new Map(release.gameApi.filter(([,v])=>v.kind==='related').map(([,v])=>[v.id,v.slug]));
  const games=projection.games.map(game=>{
    assert.ok(allowed.get(game.id)===game.slug&&!candidate.denied.includes(game.id)&&game.is_adult!==true);
    return {...game,publicEligible:true};
  });
  assert.equal(allowed.size,games.length);
  const original=decodeOrders(games,encoded,ordersPin);
  const generations=[release.generation,candidate.servingRollback.release.generation];
  assert.equal(digest(candidate.plan.manifest),generations[0]);
  assert.equal(digest(candidate.servingRollback.manifest),generations[1]);
  assert.notEqual(...generations);
  const certificateExpires=release.expiresAt;
  return async issued=>{
    const expires=issued+300000;
    assert.ok(Number.isSafeInteger(issued)&&expires<=certificateExpires);
    const generation=generations[0];
    const source={generation,revision,epoch,count:games.length,certificateExpires};
    const orders=original.map(order=>({...order,generation,epoch,revision,validUntil:expires}));
    const parts=buildPrivateQueries({source,games,orders,issued,expires});
    const owner=await prepareOwnerCards({generation,issued,expires,certificateExpires,rows:games});
    const values=[parts.search.value,parts.genre.value,owner];
    for(const value of values)assert.ok(value.generation===generation&&value.issued===issued&&value.expires===expires);
    const pins=generations.map(generation=>values.map(value=>pin({...value,generation})));
    const stable=values.map(({generation,issued,expires,...body})=>pin(body));
    return {parts,owner,receipt:{revision,epoch,issued,expires,ordersPin,stable,pins}};
  };
}
