import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {createIdentityInventory,expectedCatalogue} from './visibility-export.mjs';
import {prepareGameApiAssets,packGameApiAssets,verifyGameApiAssets} from './game-api-projections.mjs';
import {assembleFrozenPair} from './prepare-frozen-pair.mjs';
import {liveBundlePins} from './build-live-handoff.mjs';

const check=value=>assert.ok(value,'Frozen continuation inventory mismatch');

// Only the small non-reconstructable metadata is needed. No credential,
// game row, document body or executable is stored in the protected seed.
export function inventorySeed({release,frozenDocuments}){
  const {origin,aliases,runtime,sitemaps}=release;
  const {deniedIdentitiesSha256,aliasOwners,staticRouteIdentitySha256,kind}=frozenDocuments;
  const metadata={origin,aliases,runtime,sitemaps,deniedIdentitiesSha256,aliasOwners,staticRouteIdentitySha256,kind};
  check(origin==='https://www.verdict.games'&&kind==='frozen-documents-v1');
  return gzipSync(JSON.stringify(metadata)).toString('base64');
}

export function readSeed(encoded){
  check(typeof encoded==='string'&&encoded.length<16000&&/^[a-zA-Z0-9+/]+=*$/.test(encoded));
  const m=JSON.parse(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:65536}));
  check(m.origin==='https://www.verdict.games'&&m.kind==='frozen-documents-v1');
  return m;
}

// This path only admits a byte-identical static checkpoint. The original
// manifest must reconstruct exactly before a new deadline is considered.
export function regenerateHostedPair({prior,receipt,hashes,stage,seal,projection,seed,rank,now,expiresAt,predecessorPages,closedPages}){
  const {successor:active,plan:{manifest:before},source}=prior;
  const {origin,aliases,runtime,sitemaps,deniedIdentitiesSha256,aliasOwners,staticRouteIdentitySha256,kind}=readSeed(seed);
  check(digest(projection)===source.projectionSha256&&seal.projectionDigest===source.projectionSha256&&
    digest(seal)===before.artifacts.d1&&digest(hashes)===active.assetSha256&&
    projection.games.every(game=>!prior.denied.includes(game.id)));
  const documents=expectedCatalogue(createIdentityInventory(projection.games),[]).map(path=>[path,path+'.html']);
  check(documents.every(([,file])=>Object.hasOwn(hashes,file.slice(1)))&&
    documents.length===Object.keys(hashes).filter(k=>/^(game|developers)\/.+\.html$/.test(k)).length&&
    [...runtime,...sitemaps].every(file=>Object.hasOwn(hashes,file.slice(1))));
  const panel=packGameApiAssets(prepareGameApiAssets({projection,receipt:seal,
    ids:projection.games.map(game=>game.id),rank,now,expiresAt}));
  const gameApi=verifyGameApiAssets(panel.receipt,projection.games,hashes,seal.projectionDigest,expiresAt);
  const frozenDocuments={stage,seal,projectionDigest:seal.projectionDigest,deniedIdentitiesSha256,aliasOwners,
    staticRouteIdentitySha256,gameApiAssets:panel.receipt,kind,source};
  const previousFrozen=structuredClone(frozenDocuments);
  for(const file of Object.values(previousFrozen.gameApiAssets.files)){
    for(const member of file.members)member.expiresAt=active.expiresAt;
  }
  check(digest(previousFrozen)===before.frozenDocumentsSha256);
  const manifest={...before,expiresAt,frozenDocumentsSha256:digest(frozenDocuments)};
  const generation=digest(manifest);
  const plan={manifest,generation,manifestSha256:generation,expectedActive:active.generation};
  const release={origin,generation,expiresAt,documents,aliases,runtime,sitemaps,gameApi};
  const previous={frozenDocuments:previousFrozen,release:{...release,generation:active.generation,
    expiresAt:active.expiresAt,gameApi:gameApi.map(([route,p])=>[route,{...p,expiresAt:active.expiresAt}])}};
  const draft=assembleFrozenPair({prior,receipt,previous,hashes,now,expiresAt,predecessorPages,closedPages},
    {plan,release,frozenDocuments});
  return {draft,handoff:liveBundlePins(draft,previous.release,predecessorPages)};
}
