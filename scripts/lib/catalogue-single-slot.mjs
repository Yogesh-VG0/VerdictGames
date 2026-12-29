import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { catalogueDeliveryDigest } from './catalogue-schedule.mjs';
import { stageCatalogueClient } from './catalogue-static.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// The original private delivery and the Worker source never enter the
// binding. Only a fresh verified delivery can construct the combined version.
export function singleSlotDelivery(directory, tree, graphs, bundle, isolated = false, service = false) {
  if (service && !isolated) throw Error('Service must be private');
  const out = directory + '-single';
  if (existsSync(out) || tree !== catalogueDeliveryDigest(directory)) throw Error('Delivery drift');
  const read = name => JSON.parse(readFileSync(join(directory, name)));
  const receipt = read('receipt.json');
  const config = read('catalogue/wrangler.json');
  if (receipt.active !== false || Date.now() >= receipt.expires || receipt.capturedAt > Date.now() ||
      receipt.expires - receipt.capturedAt !== 21600000 || config.workers_dev !== false ||
      config.preview_urls !== false || config.routes || config.route || config.assets.run_worker_first !== true ||
      config.assets.binding !== 'ASSETS' || Object.values(config.vars).some(value => value !== 'off') ||
      graphs.length !== (receipt.client.previous ? 2 : 1) || graphs[0].sha256 !== receipt.client.current ||
      (graphs[1]?.sha256 ?? null) !== receipt.client.previous) throw Error('Unsafe asset staging');
  const tmp = mkdtempSync(directory + '-single-');
  try {
    const root = join(tmp, 'assets');
    mkdirSync(root);
    const checked = stageCatalogueClient(root, graphs);
    const packs = readdirSync(join(directory, 'packs'));
    if (checked.files !== receipt.client.files || checked.bytes !== receipt.client.bytes ||
        packs.length !== receipt.worker.files || checked.files + packs.length > 20000) throw Error('Asset count');
    const files = Object.create(null);
    for (const graph of graphs) {
      for (const [name, digest] of JSON.parse(graph.manifest.toString('utf8'))) {
        const bytes = readFileSync(join(root, 'vg-catalogue/_next/static', name));
        if (hash(bytes) !== digest) throw Error('Browser asset mismatch');
        files[name] = [digest, bytes.length];
      }
    }
    for (const name of packs) {
      if (!/^[0-9a-f]{64}\.bin$/.test(name)) throw Error('Unexpected pack');
      linkSync(join(directory, 'packs', name), join(root, name));
    }
    const source = readFileSync(join(directory, 'catalogue/index.mjs'));
    if (hash(source) !== receipt.worker.digest) throw Error('Worker drift');
    const probe = { generation: receipt.generation, client: receipt.client.current,
      deployment: receipt.deployment, capturedAt: receipt.capturedAt, expires: receipt.expires };
    if (service) {
      // stageCatalogueClient already checked each manifest, file digest
      // and cross-generation collisions. Retain no previous page bytes.
      probe.assets = Object.fromEntries(graphs.map(graph => {
        if (!/^vgcat-[0-9a-f]{32}$/.test(graph.deployment)) throw Error('Invalid client deployment');
        return [graph.deployment, Object.fromEntries(JSON.parse(graph.manifest.toString('utf8'))
          .map(([path]) => ['/vg-catalogue/_next/static/'+path,true]))];
      }));
      if (graphs[0].deployment !== receipt.deployment || Object.keys(probe.assets).length !== graphs.length)
        throw Error('Client deployment drift');
    }
    const result = bundle({
      stdin: {
        resolveDir: import.meta.dirname,
        contents: "import catalogue from 'sealed:catalogue'; import { withBrowserAssets } from './catalogue-client-edge.mjs';" +
          "import { WorkerEntrypoint } from 'cloudflare:workers';" +
          "import { readPrivateDocument, readBrowserBatch, readHistoryCheck } from './catalogue-private-readback.mjs';" +
          'const files=' + JSON.stringify(files) + ', probe=' + JSON.stringify(probe) + ';' +
          'const worker = withBrowserAssets(catalogue,files);' +
          (service ? 'export default {fetch(req,env,ctx){return trialIngress(req,worker,env,ctx,probe)}};' :
            isolated ? "export default {fetch(){return new Response(null,{status:404,headers:{'cache-control':'private, no-store'}})}};" : 'export default worker;') +
          (service ? "import { pinnedService, privateIngress, trialIngress } from './catalogue-ingress.mjs';" +
            "export class CatalogueService extends WorkerEntrypoint {fetch(req) {" +
            "return pinnedService(worker,this.env,this.ctx,probe).fetch(req)}};" : '') +
          'export class CatalogueReceipt extends WorkerEntrypoint { inspect(family) {' +
          'return readPrivateDocument(' + (service ? 'privateIngress(worker,this.env,this.ctx,probe)' : 'worker') +
          ',this.env,this.ctx,probe,family); }' +
          (isolated ? 'browser(batch){return readBrowserBatch(worker,this.env,this.ctx,probe,files,batch)}' +
            'history(mode){return readHistoryCheck(worker,this.env,this.ctx,probe,mode)}' : '') + '}',
      },
      platform: 'neutral', format: 'esm', bundle: true, minify: true, write: false,
      external: ['cloudflare:workers', 'node:crypto', 'sealed:catalogue'],
    });
    if (result.outputFiles.length !== 1) throw Error('Unverified wrapper');
    const wrapper = result.outputFiles[0].text.replace('"sealed:catalogue"', '"./catalogue.mjs"');
    if (!wrapper.includes('"./catalogue.mjs"') || wrapper.includes('sealed:catalogue')) throw Error('Missing import');
    const compressed = gzipSync(source).length + gzipSync(wrapper).length;
    if (compressed >= 3000000) throw Error('Compressed Worker size');
    mkdirSync(join(tmp, 'worker'));
    writeFileSync(join(tmp, 'worker/index.mjs'), wrapper);
    writeFileSync(join(tmp, 'worker/catalogue.mjs'), source);
    config.assets.directory = '../assets';
    config.rules = [{ type: 'ESModule', globs: ['catalogue.mjs'], fallthrough: true }];
    writeFileSync(join(tmp, 'worker/wrangler.json'), JSON.stringify(config));
    const proof = { generation: receipt.generation, files: checked.files + packs.length, compressed,
      wrapper: hash(wrapper), catalogue: hash(source), expires: receipt.expires, active: false };
    writeFileSync(join(tmp, 'proof.json'), JSON.stringify(proof));
    if (Date.now() >= receipt.expires) throw Error('Expired while bundling');
    renameSync(tmp, out);
    return proof;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
