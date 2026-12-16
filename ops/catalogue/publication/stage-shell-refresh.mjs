import { createHash } from 'node:crypto';
import { cataloguePaths, publicShell } from '../edge/public-shell.mjs';
import { prepareApplicationShell, preparePublicShell } from './prepare-public-shell.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = /^[a-f0-9]{64}$/;

// Invoked by the private preparation job. The input reader must verify the
// signed generation and visibility epoch. This stage never moves a serving
// pointer or extends a certificate. Its receipt is input to the protected
// publisher, which must recheck the expected state when committing.
export async function stageShellRefresh({ readVerifiedState, renderCatalogue, renderOffline,
  privateStore, previous, clock = Date.now }) {
  const issued=clock();
  const state=await readVerifiedState();
  const { generation, build, certificateExpires, epoch, revision }=state;
  if (![generation,build,revision].every(v=>typeof v==='string' && hex.test(v)) ||
      !Number.isSafeInteger(epoch) || epoch<0 || !Number.isSafeInteger(certificateExpires) ||
      certificateExpires<=issued+30000) throw Error('Invalid or expiring source');
  const sameSource=current=>current.generation===generation && current.build===build &&
    current.epoch===epoch && current.revision===revision && current.certificateExpires===certificateExpires;
  // Resume only immutable manifests whose bytes still match their pins.
  async function retained(receipt,kind,identity) {
    if (!receipt || !hex.test(receipt.pin) || receipt.expires<=issued+60000) return false;
    const bytes=await privateStore.get(receipt.pin);
    if (!(bytes instanceof Uint8Array) || digest(bytes)!==receipt.pin) return false;
    const doc=JSON.parse(new TextDecoder().decode(bytes));
    publicShell(doc);
    if (doc.kind!==kind || doc.generation!==identity || doc.issued>issued || doc.expires!==receipt.expires)
      return false;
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
    if (Math.min(previous.catalogue.expires,previous.application.expires)>checked+60000)
      return {changed:false};
  }
  const application = reuseApp
    ? previous.application : await stage(await prepareApplicationShell({build,issued,includeViews:true,render:renderOffline}));
  const catalogue=await stage(await preparePublicShell({generation,certificateExpires,issued,
    paths:cataloguePaths,render:renderCatalogue}));
  const next=await readVerifiedState();
  const completed=clock();
  if (!sameSource(next) || completed<issued || Math.min(application.expires,catalogue.expires)<=completed+30000)
    throw Error('Source changed or lease too short');
  return {changed:true,source:{generation,build,certificateExpires,epoch,revision},application,catalogue};

  async function stage({files,manifest,pin}) {
    for(const [key,bytes] of files) await verifyStored(key,bytes);
    await verifyStored(pin,Buffer.from(JSON.stringify(manifest)));
    return {pin,expires:manifest.expires};
  }
  async function verifyStored(key,bytes) {
    if(digest(bytes)!==key) throw Error('Invalid source digest');
    await privateStore.putIfAbsent(key,bytes);
    const copy=await privateStore.get(key);
    if(!(copy instanceof Uint8Array) || copy.byteLength!==bytes.byteLength || digest(copy)!==key)
      throw Error('Private storage readback mismatch');
  }
}
