import {createHash} from 'node:crypto';
import {applicationPaths,anonymousForms,viewPaths,cataloguePaths,publicShell} from '../edge/public-shell.mjs';
import {shellJournal} from './shell-journal.mjs';
import {stageShellRefresh} from './stage-shell-refresh.mjs';
import {renewalClock} from './renewal-clock.mjs';

// Construct once per private SQLite Durable Object. The initial protected
// publisher seeds shell_live. No public fetch, credential or bootstrap path.
// Heavy rendering and bundle preparation belong in the private adapters.
export function createShellRenewal(options) {
  return renewalClock({...options,publisher:shellPublisher(options)});
}

export function shellPublisher({storage,verifyActive,fence,clock=Date.now,
  readVerifiedState,privateStore,renderOffline,renderCatalogue,discoveryPaths=[],
  prepareQueries,bundles}) {
  const paths=[...cataloguePaths,...discoveryPaths];
  const application=[...applicationPaths,...anonymousForms,...viewPaths];
  const journal=shellJournal(storage,verifyActive,fence,clock);
  async function read(pin,size) {
    const bytes=await privateStore.get(pin);
    if(!(bytes instanceof Uint8Array) || (size!==undefined && bytes.byteLength!==size) ||
       createHash('sha256').update(bytes).digest('hex')!==pin)
      throw Error('Lost immutable shell data');
    return bytes;
  }
  // A restart can occur after the stage checkpoint but before the final
  // bundle readback. Never rely on the checkpoint as proof of retention.
  async function manifest(receipt,identity,kind,expected) {
    const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await read(receipt.pin)));
    publicShell(doc);
    if(doc.kind!==kind || doc.generation!==identity || doc.expires!==receipt.expires ||
       doc.issued>clock() || doc.pages.length!==expected.length ||
       doc.pages.some((page,i)=>page.path!==expected[i] || (!kind &&
          (!Number.isSafeInteger(page.validUntil) || page.validUntil<doc.expires))))
      throw Error('Stale renewal manifest');
    for(const page of doc.pages)await read(page.hash,page.size);
    return doc;
  }
  const publisher={
    ...journal,
    stageShell:previous=>stageShellRefresh({previous,clock,readVerifiedState,privateStore,
      renderOffline,renderCatalogue,discoveryPaths:paths.slice(cataloguePaths.length)}),
    async readVerifiedQueries(staged) {
      const {source}=staged;
      const catalogue=await manifest(staged.catalogue,source.generation,undefined,paths);
      await manifest(staged.application,source.build,'application',application);
      const current=await readVerifiedState();
      if(!['generation','build','revision','epoch','certificateExpires','ownerCards']
        .every(key=>source[key]===current[key]))throw Error('Renewal source drift');
      const {issued,expires}=catalogue;
      const parts=await prepareQueries({source:current,issued,expires});
      if(parts.search.value.issued!==issued || parts.search.value.expires!==expires)
        throw Error('Renewal lease mismatch');
      return parts;
    },
    hasBundle:key=>bundles.hasBundle(key),
    stageBundleIfAbsent:(key,part)=>bundles.stageBundleIfAbsent(key,part),
    verifyBundle:(key,part)=>bundles.verifyBundle(key,part)
  };
  return publisher;
}
