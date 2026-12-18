import { createHash } from 'node:crypto';
import { cataloguePaths, publicShell } from '../edge/public-shell.mjs';
import { prepareApplicationShell, preparePublicShell } from './prepare-public-shell.mjs';

// Leave two minutes for preparation and propagation inside the five-minute lease.
// A missed window cannot turn a stale certificate into an overlap.
const refreshLead = 120_000;
const rolloutFloor = 60_000;

export function shellRefreshDue(active) {
  if (![active.application.expires,active.catalogue.expires].every(Number.isSafeInteger))
    throw Error('Invalid refresh deadline');
  const expires=Math.min(active.application.expires,active.catalogue.expires);
  return expires-refreshLead;
}

export function requireShellOverlap(active, staged, now=Date.now()) {
  const cutoff=shellRefreshDue(active)+refreshLead-rolloutFloor;
  if (![active,staged].every(receipt=>[receipt.application.pin,receipt.catalogue.pin,receipt.source.generation,
        receipt.source.revision,receipt.source.build].every(hash=>typeof hash==='string' && hex.test(hash)) &&
        Number.isSafeInteger(receipt.source.epoch) && receipt.source.epoch>=0 &&
        Number.isSafeInteger(receipt.source.certificateExpires) &&
        receipt.catalogue.expires<=receipt.source.certificateExpires) ||
      staged.changed!==true || !Number.isSafeInteger(now) || now>=cutoff ||
      staged.catalogue.pin===active.catalogue.pin ||
      shellRefreshDue(staged)<=now || staged.catalogue.expires<=active.catalogue.expires ||
      !['generation','build','epoch','revision','certificateExpires','ownerCards'].every(key=>active.source[key]===staged.source[key]) ||
      staged.catalogue.expires>active.source.certificateExpires)
    throw Error('No safe same-source publication overlap');
  return cutoff;
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = /^[a-f0-9]{64}$/;

// Invoked by the private preparation job. The input reader must verify the
// signed generation and visibility epoch. This stage never moves a serving
// pointer or extends a certificate. Its receipt is input to the protected
// publisher, which must recheck the expected state when committing.
export async function stageShellRefresh({ readVerifiedState, renderCatalogue, renderOffline, discoveryPaths=[],
  privateStore, previous, clock = Date.now }) {
  if (!Array.isArray(discoveryPaths) || discoveryPaths.length>32) throw Error('Invalid preparation set');
  const paths=[...cataloguePaths,...discoveryPaths];
  const issued=clock();
  const state=await readVerifiedState();
  const { generation, build, certificateExpires, epoch, revision }=state;
  if ((state.ownerCards!==undefined && state.ownerCards!==true) || ![generation,build,revision].every(v=>typeof v==='string' && hex.test(v)) ||
      !Number.isSafeInteger(epoch) || epoch<0 || !Number.isSafeInteger(certificateExpires) ||
      certificateExpires<=issued+30000) throw Error('Invalid or expiring source');
  const sameSource=current=>current.generation===generation && current.build===build &&
    current.epoch===epoch && current.revision===revision && current.certificateExpires===certificateExpires &&
    current.ownerCards===state.ownerCards;
  // Resume only immutable manifests whose bytes still match their pins.
  async function retained(receipt,kind,identity) {
    if (!receipt || !hex.test(receipt.pin) || receipt.expires<=issued+refreshLead) return false;
    const bytes=await privateStore.get(receipt.pin);
    if (!(bytes instanceof Uint8Array) || digest(bytes)!==receipt.pin) return false;
    const doc=JSON.parse(new TextDecoder().decode(bytes));
    publicShell(doc);
    if (doc.kind!==kind || doc.generation!==identity || doc.issued>issued || doc.expires!==receipt.expires)
      return false;
    if (!kind && (doc.pages.length!==paths.length || doc.pages.some((page,i)=>page.path!==paths[i]))) return false;
    // A retained manifest can outlive individual objects after interruption or retention.
    // Rebuild missing objects through putIfAbsent. Never overwrite corrupt immutable bytes.
    for (const page of doc.pages) {
      const body=await privateStore.get(page.hash);
      if (!(body instanceof Uint8Array) || body.byteLength!==page.size || digest(body)!==page.hash) return false;
    }
    return true;
  }
  const reuseApp=previous?.source.build===build && await retained(previous.application,'application',build);
  const current=reuseApp && sameSource(previous.source) && await retained(previous.catalogue,undefined,generation);
  if (current) {
    const next=await readVerifiedState();
    const checked=clock();
    if (!sameSource(next) || checked<issued) throw Error('Source changed during retention check');
    if (checked<shellRefreshDue(previous))
      return {changed:false};
  }
  await privateStore.prune?.();
  const application = reuseApp
    ? previous.application : await stage(await prepareApplicationShell({build,issued,includeViews:true,render:renderOffline}));
  const catalogue=await stage(await preparePublicShell({generation,certificateExpires,issued,
    paths,render:renderCatalogue}));
  const next=await readVerifiedState();
  const completed=clock();
  if (!sameSource(next) || completed<issued || Math.min(application.expires,catalogue.expires)<=completed+30000)
    throw Error('Source changed or lease too short');
  return {changed:true,source:{generation,build,certificateExpires,epoch,revision,...(state.ownerCards===true?{ownerCards:true}:{})},application,catalogue};

  async function stage({files,manifest,pin}) {
    for(const [key,bytes] of files) await verifyStored(key,bytes,manifest.expires);
    await verifyStored(pin,Buffer.from(JSON.stringify(manifest)),manifest.expires);
    return {pin,expires:manifest.expires};
  }
  async function verifyStored(key,bytes,expires) {
    if(digest(bytes)!==key) throw Error('Invalid source digest');
    await privateStore.putIfAbsent(key,bytes,expires);
    const copy=await privateStore.get(key);
    if(!(copy instanceof Uint8Array) || copy.byteLength!==bytes.byteLength || digest(copy)!==key)
      throw Error('Private storage readback mismatch');
  }
}
