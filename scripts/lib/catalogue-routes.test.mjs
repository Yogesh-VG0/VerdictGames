import { packGameSelection } from './catalogue-selection.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { appendCataloguePicker, compileCatalogueRoutes, decodeCatalogueRoute } from './catalogue-routes.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');

function release(revision = '4.' + hash('exclusions'), capturedAt = 1798441895991, studio = false) {
  const index = {};
  const assets = new Map();
  for (const prefix of ['/game', '/developers']) {
    const parts = ['html', 'flight', '/_tree', '/_head', '/_index', prefix,
      prefix + '/$d$slug', prefix + '/$d$slug/__PAGE__'];
    const bodies = parts.map(part => Buffer.from(prefix + part));
    if (studio && prefix === '/developers') {
      bodies[0] = Buffer.from('<a href="/game/example"></a>');
      bodies[1] = Buffer.from('2a:["$","component",null,{"slug":"example","initialHub":{"gameCount":1,"games":[{"slug":"example"}]}}]');
      bodies[7] = bodies[1];
    }
    const lengths = bodies.map(b => b.length);
    const offsets = [0];
    const file = Buffer.concat(bodies.map(b => {
      const bytes = gzipSync(b);
      offsets.push(offsets.at(-1) + bytes.length);
      return bytes;
    }));
    const sha = hash(file);
    assets.set('/' + sha + '.bin', file);
    index[prefix + '/example'] = { encoding: 'gzip', lengths, sha, length: file.length, parts, offsets };
  }
  return { index, assets, revision, capturedAt, withdrawn: () => false,
    generation: hash(JSON.stringify([revision, capturedAt, index])) };
}

test('reconstruct both document families from the compact lookup', () => {
  const args = release();
  const { table, parts } = compileCatalogueRoutes(args);
  assert.equal(Object.getPrototypeOf(table), null);
  for (const [route, entry] of Object.entries(args.index)) {
    assert.deepEqual(decodeCatalogueRoute(table[route], parts), entry);
  }
});

test('reject stale approval, withdrawals, extra files and path substitutions', () => {
  const r = release();
  assert.throws(() => compileCatalogueRoutes({ ...r, capturedAt: r.capturedAt + 1 }), /generation/);
  assert.throws(() => compileCatalogueRoutes({ ...r, withdrawn: k => k.startsWith('/developers/') }), /route/);
  assert.throws(() => compileCatalogueRoutes({ ...r, assets: new Map() }), /release/);
  const entry = r.index['/game/example'];
  delete r.index['/game/example'];
  r.index['/game/different'] = entry;
  assert.throws(() => compileCatalogueRoutes(r), /generation/);
  r.index['/game/../admin'] = entry;
  delete r.index['/game/different'];
  assert.throws(() => compileCatalogueRoutes(r), /route/);
});

test('reject corrupt bodies, invalid lengths and changed segment ordering', () => {
  const r = release();
  const entry = r.index['/game/example'];
  entry.offsets[1] = 0;
  assert.throws(() => compileCatalogueRoutes(r), /offsets/);
  const changed = release();
  changed.index['/game/example'].parts.reverse();
  assert.throws(() => compileCatalogueRoutes(changed), /segments/);
  const corrupt = release();
  corrupt.assets.values().next().value[0] ^= 1;
  assert.throws(() => compileCatalogueRoutes(corrupt), /file/);
  const mismatch = release();
  mismatch.index['/game/example'].lengths[0]++;
  assert.throws(() => compileCatalogueRoutes(mismatch), /body/);
});

test('packed Worker checks the live revision after asset I/O and never falls back on denial', async () => {
  const { createCatalogueWorker } = await import('./catalogue-worker.mjs');
  const { catalogueRevision, epoch, visibilityExclusions } = await import('../../src/lib/catalogue-revision.mjs');
  const source = release(catalogueRevision, Date.now() - 1000);
  const deployment = 'vgcat-' + 'a'.repeat(32);
  const html = Buffer.from(String.raw`<html data-dpl-id="${deployment}">
    <link rel="canonical" href="https://www.verdict.games/compare"/>
    <a href="/game/example"></a><button aria-label="Remove first game"></button>
    <script>{\"g1\":\"example\",\"g2\":\"\",</script></html>`);
  const original=source.index['/game/example'];
  const key='/'+original.sha+'.bin';
  const {pack,entry}=appendCataloguePicker('/game/example',original,source.assets.get(key),html,deployment);
  source.assets.delete(key);
  source.assets.set('/'+entry.sha+'.bin',pack);
  source.index['/game/example']=entry;
  source.deployment=deployment;
  source.generation=hash(JSON.stringify([source.revision,source.capturedAt,source.index]));
  const { generation } = source;
  const security = {
    'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=300',
    'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=()',
  };
  const config = { ...source, ...compileCatalogueRoutes(source), security, deployment };
  const events = [];
  const worker = createCatalogueWorker(config, () => {
    events.push('dynamic');
    return new Response('dynamic');
  });
  const request = (path, headers = {}) => Object.assign(
    new Request('https://www.verdict.games' + path, { headers }),
    { cf: { clientAcceptEncoding: 'gzip' } },
  );
  let deny = false;
  const env = {
    PUBLIC_GENERATION: generation, ACTIVE_GENERATION: generation, FLIGHT_GENERATION: generation,
    VERDICT_VISIBILITY_ACCESS: 'a'.repeat(64),
    ASSETS: { async fetch(url) {
      events.push('asset');
      return new Response(source.assets.get(new URL(url).pathname));
    } },
    LEDGER: { async fetch(url, { headers }) {
      events.push('ledger');
      const challenge = new Headers(headers).get('x-visibility-challenge');
      return new Response(null, { status: 204, headers: {
        'cache-control': 'private, no-store', 'x-visibility-challenge': challenge,
        'x-visibility-epoch': String(deny ? epoch + 1 : epoch),
        'x-visibility-exclusions': visibilityExclusions,
      } });
    } },
  };
  for (const prefix of ['/game', '/developers']) {
    const path = prefix + '/example';
    const response = await worker.fetch(request(path), env);
    assert.equal(response.status, 200);
    assert.deepEqual(events.splice(0), ['asset', 'ledger']);
    assert.equal(gunzipSync(await response.arrayBuffer()).toString(), prefix + 'html');
    const segment = await worker.fetch(request(path, {
      rsc: '1', 'x-deployment-id': deployment, 'next-router-segment-prefetch': '/_head',
    }), env);
    assert.equal(gunzipSync(await segment.arrayBuffer()).toString(), prefix + '/_head');
    assert.deepEqual(events.splice(0), ['asset', 'ledger']);
    deny = true;
    const refused = await worker.fetch(request(path), env);
    assert.equal(refused.status, 503);
    assert.equal(await refused.text(), '');
    assert.deepEqual(events.splice(0), ['asset', 'ledger']);
    deny = false;
    const absent = { ...env, ASSETS: { fetch() {
      events.push('missing');
      return new Response(null, { status: 404 });
    } } };
    assert.equal(await (await worker.fetch(request(path), absent)).text(), 'dynamic');
    assert.deepEqual(events.splice(0), ['missing', 'ledger', 'dynamic']);
    deny = true;
    assert.equal((await worker.fetch(request(path), absent)).status, 503);
    assert.deepEqual(events.splice(0), ['missing', 'ledger']);
    deny = false;
    assert.equal((await worker.fetch(request(path), { ...absent, PRIVATE_READBACK: true })).status, 503);
    assert.equal((await worker.fetch(request(path, { rsc: '1', 'x-deployment-id': deployment }), absent)).status, 503);
    assert.deepEqual(events.splice(0), ['missing', 'missing']);
    const { catalogueHandler, catalogueIngress } = await import('./catalogue-ingress.mjs');
    const probe = {generation,deployment,capturedAt:source.capturedAt,expires:source.capturedAt+21600000};
    // Node's Request does not implement Cloudflare's cf extension.
    const adapter = { fetch(req,bindings) {
      Object.assign(req,{cf:{clientAcceptEncoding:'gzip'}});
      return worker.fetch(req,bindings);
    }};
    const access='d'.repeat(64);
    const trial=()=>Object.assign(new Request(catalogueIngress+path,{headers:{
      'x-vg-origin':access,'x-vg-catalogue-trial':deployment,
    }}),{cf:{clientAcceptEncoding:'gzip'}});
    const origin = catalogueHandler(adapter,absent,{},access,probe);
    const {trialIngress}=await import('./catalogue-ingress.mjs');
    const client='9'.repeat(64);
    const ordinary=(scope,url,headers={})=>trialIngress(Object.assign(new Request(catalogueIngress+url,
      {headers:{'x-vg-origin':access,...headers}}),{cf:{clientAcceptEncoding:'gzip'}}),
      adapter,{...env,CLIENT_SHA256:client,CATALOGUE_TRIAL_ACCESS:scope+':'+generation+':'+access},{},{...probe,client});
    const removed=prefix+'/previously-listed';
    if (prefix==='/game') {
      const url='/compare?g1=example';
      assert.equal((await ordinary('retained-v1',url)).status,404);
      assert.equal((await ordinary('catalogue-v1',url,{cookie:'session'})).status,404);
      for(const extra of ['&g2=another','&g1=example','&sort=new']){
        const dynamic=await ordinary('catalogue-v1',url+extra);
        assert.equal(dynamic.status,307);
        assert.equal(dynamic.headers.get('location'),'https://www.verdict.games'+url+extra+'&__vg_dynamic=1');
      }
      assert.deepEqual(events.splice(0),[]);
      const retired='/compare?g1=retired';
      const returned=await ordinary('catalogue-v1',retired);
      assert.equal(returned.status,307);
      assert.equal(returned.headers.get('location'),'https://www.verdict.games'+retired+'&__vg_dynamic=1');
      assert.deepEqual(events.splice(0),['ledger']);
      const picker=await ordinary('catalogue-v1',url);
      assert.equal(picker.status,200);
      assert.deepEqual(gunzipSync(await picker.arrayBuffer()),html);
      assert.deepEqual(events.splice(0),['asset','ledger']);
      deny=true;
      const stalePicker=await ordinary('catalogue-v1',retired);
      assert.equal(stalePicker.status,503);
      assert.ok(!stalePicker.headers.has('location'));
      assert.deepEqual(events.splice(0),['ledger']);
      const refused=await ordinary('catalogue-v1',url);
      assert.equal(refused.status,503);
      assert.ok(!refused.headers.has('location'));
      assert.deepEqual(events.splice(0),['asset','ledger']);
      deny=false;
    }
    assert.equal((await ordinary('retained-v1',removed)).status,404);
    assert.equal((await ordinary('catalogue-v1',removed,{cookie:'session'})).status,404);
    assert.deepEqual(events.splice(0),[]);
    assert.equal((await ordinary('catalogue-v1',path)).status,200);
    assert.deepEqual(events.splice(0),['asset','ledger']);
    const gap=await ordinary('catalogue-v1',removed);
    assert.equal(gap.status,307);
    assert.equal(gap.headers.get('location'),'https://www.verdict.games'+removed+'?__vg_dynamic=1');
    assert.deepEqual(events.splice(0),['ledger']);
    deny=true;
    const stale=await ordinary('catalogue-v1',removed);
    assert.equal(stale.status,503);
    assert.equal(stale.headers.has('location'),false);
    assert.deepEqual(events.splice(0),['ledger']);
    deny=false;
    const back = await origin(trial());
    assert.equal(back.status,307);
    assert.equal(back.headers.get('location'),'https://www.verdict.games'+path+'?__vg_dynamic=1');
    assert.deepEqual(events.splice(0), ['missing','ledger']);
    deny=true;
    const withdrawn = await origin(trial());
    assert.equal(withdrawn.status,503);
    assert.equal(withdrawn.headers.has('location'),false);
    assert.deepEqual(events.splice(0), ['missing','ledger']);
    deny=false;
    const offline = catalogueHandler(adapter,{...absent,LEDGER:null},{},access,probe);
    assert.equal((await offline(trial())).status,503);
    assert.deepEqual(events.splice(0), []);
    const unreachable = createCatalogueWorker(config, async () => {
      events.push('offline');
      throw Error('origin unavailable');
    });
    const failed = await unreachable.fetch(request(path), absent);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(events.splice(0), ['missing', 'ledger', 'offline']);
    for (const status of [403, 429, 503]) {
      const offline = createCatalogueWorker(config, req => {
        events.push(req.redirect);
        return new Response(null, { status });
      });
      const fallback = await offline.fetch(request(path), absent);
      assert.equal(fallback.status, status);
      if (status === 503) assert.match(fallback.headers.get('cache-control'), /no-store/);
      assert.deepEqual(events.splice(0), ['missing', 'ledger', 'manual']);
    }
    const key = '/' + source.index[path].sha + '.bin';
    source.assets.get(key)[0] ^= 1;
    assert.equal((await worker.fetch(request(path), env)).status, 503);
    assert.deepEqual(events.splice(0), ['asset']);
    await worker.fetch(request(path, { cookie: 'session=fixture' }), env);
    assert.deepEqual(events.splice(0), ['dynamic']);
  }
});

test('delivery build binds the route inventory, client and source and starts with no public routes', async (t) => {
  const { buildCatalogueDelivery, stageCatalogueDelivery } = await import('./catalogue-delivery.mjs');
  const { catalogueRevision } = await import('../../src/lib/catalogue-revision.mjs');
  const source = release(catalogueRevision, Date.now()-2000, true);
  const { capturedAt, generation, index, assets } = source;
  const paths = Object.keys(index);
  const deployment = 'vgcat-' + '9'.repeat(32);
  const approved = {
    deployment, files: paths.length, generation, capturedAt, expires: capturedAt + 21600000,
    source: hash('verified pack'), active: false,
  };
  const checked = {
    pathDigest: hash(JSON.stringify([...paths].sort())), client: hash('browser'), deployment,
    routes: paths.length, digest: approved.source,
  };
  const current = { checked, release: approved, paths };
  const security = {
    'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=300',
    'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=()',
  };
  const rows = [{id:'a',slug:'example',title:'Title',is_adult:false,developer:'Example',cover_image:'cover'}];
  const studioSource = { rows, inventory: rows };
  const args = { current, index, assets, security, studioSource,
    bundle: opts => ({outputFiles:[{text:opts.stdin.contents}]}) };
  const { config, script } = buildCatalogueDelivery(args);
  const fs = await import('node:fs');
  const { join } = await import('node:path');
  const root = fs.mkdtempSync(join((await import('node:os')).tmpdir(), 'vg-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'release');
  const manifest = Buffer.from(JSON.stringify([['chunks/a.js',hash('client')]]));
  const full = { ...args, current: { ...current, root, manifest, checked: { ...checked, client: hash(manifest) } } };
  fs.mkdirSync(join(root,'chunks'));
  fs.writeFileSync(join(root,'chunks/a.js'), 'wrong');
  assert.throws(() => stageCatalogueDelivery(out, full), /digest/);
  assert.deepEqual(fs.readdirSync(root), ['chunks']);
  fs.writeFileSync(join(root,'chunks/a.js'), 'client');
  const receipt = stageCatalogueDelivery(out, full);
  assert.equal(receipt.active, false);
  assert.equal(receipt.worker.files, 2);
  const priorId='vgcat-'+'8'.repeat(32);
  const oldManifest=Buffer.from(JSON.stringify([['chunks/old.js',hash('prior')]]));
  fs.writeFileSync(join(root,'chunks/old.js'),'prior');
  const previous={root,manifest:oldManifest,
    checked:{...checked,client:hash(oldManifest),deployment:priorId},
    release:{...approved,generation:hash('old catalogue'),deployment:priorId,
      capturedAt:capturedAt-21600000,expires:capturedAt}};
  const paired=join(root,'paired');
  stageCatalogueDelivery(paired,{...full,previous});
  const { inspectTrial } = await import('./catalogue-preview.mjs');
  const { singleSlotDelivery } = await import('./catalogue-single-slot.mjs');
  const { catalogueDeliveryDigest } = await import('./catalogue-schedule.mjs');
  const { graphs }=inspectTrial(full.current,previous);
  const tree=catalogueDeliveryDigest(paired);
  const bundle=opts=>({outputFiles:[{text:opts.stdin.contents.replace("'sealed:catalogue'",'"sealed:catalogue"')}]});
  assert.throws(()=>singleSlotDelivery(paired,tree,[graphs[0],{...graphs[1],deployment}],bundle,true,true),
    /deployment drift/);
  singleSlotDelivery(paired,tree,graphs,bundle,true,true);
  const wrapper=fs.readFileSync(join(paired+'-single','worker/index.mjs'),'utf8');
  assert.ok(wrapper.includes('return trialIngress(req,worker,env,ctx,probe)'));
  assert.ok(!wrapper.includes('CATALOGUE_TRIAL_ACCESS'));
  const probe=JSON.parse(wrapper.split(', probe=')[1].split(';')[0]);
  assert.deepEqual(probe.assets,{
    [deployment]:{'/vg-catalogue/_next/static/chunks/a.js':true},
    [priorId]:{'/vg-catalogue/_next/static/chunks/old.js':true},
  });
  assert.equal(wrapper.includes(previous.release.generation),false);
  assert.equal(receipt.client.files, 1);
  assert.deepEqual(fs.readdirSync(join(out,'client/public')).sort(), ['_headers','vg-catalogue']);
  assert.deepEqual(fs.readdirSync(join(out,'catalogue')).sort(), ['index.mjs','wrangler.json']);
  const stagedConfig = JSON.parse(fs.readFileSync(join(out,'catalogue/wrangler.json')));
  assert.equal(stagedConfig.assets.directory, '../packs');
  assert.equal(fs.readdirSync(join(out,'catalogue',stagedConfig.assets.directory)).length, 2);
  assert.equal(hash(fs.readFileSync(join(out,'catalogue/index.mjs'))), receipt.worker.digest);
  assert.throws(() => stageCatalogueDelivery(out, full), /already exists/);
  assert(script.includes(checked.client));
  assert.equal(config.workers_dev,false);
  assert.equal(config.preview_urls,false);
  assert.equal(config.routes,undefined);
  assert.equal(config.assets.run_worker_first,true);
  assert(Object.values(config.vars).every(value => value === 'off'));
  for (const change of [
    { checked: {...checked, client: ''} },
    { release: {...approved, active: true} },
    { release: {...approved, source: hash('unapproved')} },
    { release: {...approved, expires: Date.now() - 1} },
    { paths: [paths[0], paths[0]] },
  ]) assert.throws(() => buildCatalogueDelivery({...args,current:{...current,...change}}));
  assert.throws(() => buildCatalogueDelivery({...args,studioSource:undefined}), /Missing independent/);
  const changed = [...rows, { ...rows[0], id:'b', slug:'another' }];
  assert.throws(() => buildCatalogueDelivery({...args,studioSource:{rows:changed, inventory:rows}}), /Unqualified/);
  assert.throws(() => buildCatalogueDelivery({...args,studioSource:{rows:changed, inventory:changed}}), /Incomplete studio HTML/);
  assert.throws(() => buildCatalogueDelivery({...args,security:{}}));
  assert.throws(() => buildCatalogueDelivery({...args,bundle:()=>({outputFiles:[]})}));
});


test('a picker is bound to its selection, game pack, client and generation', () => {
  const args = release();
  const path = '/game/example';
  const entry = args.index[path];
  const key = '/' + entry.sha + '.bin';
  const file = args.assets.get(key);
  const deployment = 'vgcat-' + 'a'.repeat(32);
  const html = Buffer.from(String.raw`<html data-dpl-id="${deployment}">
    <link rel="canonical" href="https://www.verdict.games/compare"/>
    <a href="/game/example"></a><button aria-label="Remove first game"></button>
    <script>{\"g1\":\"example\",\"g2\":\"\",</script></html>`);
  const { pack, entry: next } = appendCataloguePicker(path, entry, file, html, deployment);
  const row = { id: 'a', slug: 'example', release_status: null, is_adult: false };
  const selection = { path, row, id: 'a', entry, file, deployment, readPicker: () => html };
  assert.deepEqual(packGameSelection(selection), { pack, entry: next });
  for (const status of ['CANCELLED', 'canceled', 'withdrawn', 'delisted']) {
    const result = packGameSelection({
      ...selection, row: { ...row, release_status: status },
      readPicker: () => assert.fail('Unavailable games must keep dynamic Compare'),
    });
    assert.equal(result.pack, file);
    assert.equal(result.entry, entry);
  }
  for (const change of [{ slug: 'other' }, { id: 'b' }, { is_adult: true }, { release_status: undefined }]) {
    assert.throws(() => packGameSelection({ ...selection, row: { ...row, ...change } }), /Unverified/);
  }
  assert.throws(() => packGameSelection({ ...selection, readPicker: () => Buffer.from('unavailable') }), /mismatch/);

  assert.throws(() => appendCataloguePicker('/game/another', entry, file, html, deployment));
  assert.throws(() => appendCataloguePicker('/developers/example', entry, file, html, deployment));
  assert.throws(() => appendCataloguePicker(path, next, pack, html, deployment));
  args.assets.delete(key);
  args.assets.set('/' + next.sha + '.bin', pack);
  args.index[path] = next;
  args.deployment = deployment;
  assert.throws(() => compileCatalogueRoutes(args), /generation mismatch/);
  args.generation = hash(JSON.stringify([args.revision, args.capturedAt, args.index]));
  assert.throws(() => compileCatalogueRoutes({ ...args, deployment: 'vgcat-' + 'b'.repeat(32) }));
  const { table, parts } = compileCatalogueRoutes(args);
  assert.deepEqual(decodeCatalogueRoute(table[path], parts), next);
});
