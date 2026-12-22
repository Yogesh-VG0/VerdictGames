import {verifyInactiveCursor,inactiveVersion} from './inactive-upload.mjs';
import {setImmediate as yieldIO} from 'node:timers/promises';
import {publicRequest,publishReviewedArchive,publishVerifiedPair} from './publish-verified-pair.mjs';
import {readAcceptedRoutes} from './accepted-pair-routes.mjs';
import {restageHostedPair} from './restage-hosted-pair.mjs';
import {reviewPairReuse,readIsolationApi} from './review-pair-reuse.mjs';
import {applicationServices} from './application-services.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,appendFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {openAdministrativeReadBudget} from './administrative-read-budget.mjs';
import {createPublicationD1,openPublicationSource,readPublicationQuota,verifyPublicationSource} from './hosted-publication-adapters.mjs';
import {createScopedRenewalCloudflare} from './renew-scoped-publication.mjs';
import {openHostedPublication} from './hosted-publication.mjs';
import {observeRenewal} from './observe-renewal.mjs';
import {verifyStaticCheckpointIntake} from './hosted-static-provider.mjs';
import {verifyServingCutoverReceipt} from './serving-catalogue-cutover.mjs';
import {readServingCatalogueCompletion} from './prepare-serving-catalogue.mjs';
import {verifyFullCatalogueStageReceipt,readFullCatalogueStage} from './stage-full-catalogue.mjs';
import {acceptedBridgeRoutes} from './verified-bridge-predecessor.mjs';
import {inspectLiveGatewayPair,cloudflareRouteIdentity} from './cloudflare-routing.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {offlineRanking} from './offline-ranking.mjs';
import {regenerateHostedPair} from './hosted-pair-regeneration.mjs';
import {sealPair,openPair} from './paired-artifact.mjs';
import {readApplicationModules} from './read-application-modules.mjs';
import {detachedRender,readPageInputs} from './hosted-page-inputs.mjs';
import {buildPageLanes,coverageWindows} from './build-page-lanes.mjs';
import {requireLiveCoverage,verifyPrivateRelease} from './verify-private-release.mjs';
import {preparationMode,verifyFallbackFeed} from './preparation-mode.mjs';
import {privateParts} from './private-parts.mjs';
import {pairedRuntimeReceipts} from './paired-runtime-receipts.mjs';
import {prepareQueryLanes,compileQueryLane} from './prepare-query-lanes.mjs';
import {pathToFileURL} from 'node:url';
import {preparePairQueries} from './prepare-pair-queries.mjs';
import {buildPairModules} from './build-pair-modules.mjs';

const check=value=>assert.ok(value,'Protected continuation verification failed');
const hash=value=>createHash('sha256').update(value).digest('hex');
const hour=3600000;
let phase='configuration';

async function prepare(env){
  const mode=preparationMode(env,JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8')));
  check(env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true'&&env.CATALOGUE_PUBLISHER_ENABLED==='false'&&
    hash(env.CATALOGUE_PAIR_INVENTORY)==='f1abb41f0cd8f09eee91ec3710c289d5bcb0d9997eee2a8a9186bcf0bf9fe63a');
  const config=JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG);
  const {accountId,workerName,visibilityDatabaseId,catalogueDatabaseId}=config;
  const readToken=env.CATALOGUE_PUBLISHER_CF_READ_TOKEN.trim();
  check(workerName==='verdictgames-offline-scoped-preview'&&catalogueDatabaseId!==visibilityDatabaseId);
  const cloudFor=(workerName,readBudget)=>createScopedRenewalCloudflare({accountId,workerName,visibilityDatabaseId,
    workerReadToken:readToken,ledgerReadToken:readToken,readBudget});
  phase='read lease';
  const accounting=createPublicationD1({accountId,databaseId:visibilityDatabaseId,readToken,
    writeToken:env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN.trim()});
  const budget=await openAdministrativeReadBudget({control:accounting,limit:32000,
    readUsage:()=>readPublicationQuota({...config,analyticsToken:readToken,billingToken:readToken,
      waitForRollover:ms=>new Promise(resolve=>setTimeout(resolve,ms))})});
  const key=Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY,'base64');
  let sql;
  try{
    const db=databaseId=>createPublicationD1({accountId,databaseId,readToken,readBudget:budget,defaultReadRows:64});
    const control=db(visibilityDatabaseId),catalogue=db(catalogueDatabaseId),cloud=cloudFor(workerName,budget);
    phase='signed journal';
    const claim=()=>control.prepare(`SELECT q.body,q.signature,q.candidate_sha256,h.claim_utc,h.accepted_utc,h.receipt,
      (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games LIMIT 8)) AS denied
      FROM hosted_publication_candidate q JOIN hosted_publication_transition h
        ON h.predecessor=q.body->>'$.active.workerVersion' AND h.candidate_sha256=q.candidate_sha256
        AND h.target=q.body->>'$.successor.workerVersion' WHERE q.slot=1 AND h.accepted_utc IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=h.target)
        AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition_event WHERE predecessor=h.target)`,64).bind().first();
    const initial=await claim();
    const opened=openHostedPublication(initial,key),prior=opened.candidate;
    check(prior.source.projectRef===config.sourceProjectRef&&prior.servingRollback?.tableGeneration&&
      digest(JSON.parse(initial.denied).sort())===digest([...prior.denied].sort()));
    const {held,staged,routePin}=Object.hasOwn(JSON.parse(initial.receipt),'pairedRoutes')?
      readAcceptedRoutes({opened,claim:initial,key:env.CATALOGUE_PAIR_STORAGE_KEY,base:config}):
      {held:JSON.parse(env.CATALOGUE_PRIVATE_ROUTE),staged:JSON.parse(env.CATALOGUE_STAGED_ROUTES),
        routePin:env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256};
    phase='paired clocks';
    async function shell(lane){
      const {name,version,etag}=staged[lane].workers.SHELL;
      const client=cloudFor(name);
      check(/^verdictgames-r[0-9a-f]{12}-shell$/.test(name)&&await client.readDeployment()===version);
      const {resources}=await client.readVersion(version);
      check(resources.script.etag===etag);
      const vars=Object.fromEntries(resources.bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text]));
      check(vars.RELEASE_PIN===staged[lane].pin&&vars.PUBLIC_CATALOGUE_GENERATION===staged[lane].signedOrigin&&
        /^\d{13}$/.test(vars.SHELL_LAST_EXPIRES)&&Number(vars.SHELL_FIRST_ISSUED)<=Date.now());
      return vars;
    }
    const [a,b]=await Promise.all(['successor','recovery'].map(shell));
    const pages=Number(a.SHELL_LAST_EXPIRES);
    const closedPages=env.RECOVER_CLOSED_PAGES==='true';
    if(closedPages)check(!mode.leadHours&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&
      env.GITHUB_ACTOR_ID==='175027490'&&!env.CATALOGUE_PAIR_POLICY_ENABLED&&
      (mode.full||env.PRIVATE_PAIR_REQUEST||env.PAIR_PUBLIC_REQUEST)&&!env.PAIR_REUSE_REVIEW);
    check(a.APP_BUILD===b.APP_BUILD&&a.SHELL_LAST_EXPIRES===b.SHELL_LAST_EXPIRES);
    const publicUntil=env.PAIR_PUBLIC_REQUEST&&!closedPages?publicRequest(env).until:undefined;
    if(closedPages)check(pages>0&&pages<=Date.now()&&prior.successor.expiresAt>Date.now()+hour+300000);
    else requireLiveCoverage(pages,Date.now(),publicUntil);
    if(mode.leadHours&&pages>Date.now()+mode.leadHours*hour)return {outcome:'not-due',pages};
    phase='live route and admission';
    const version=await cloudFor('verdictgames-shared-catalogue-admission').readDeployment();
    const expiredPair={live:true,...(closedPages&&{closedPages}),pages,admission:prior.successor.expiresAt,version};
    const bridge={kind:'acknowledged-withdrawal-v1',candidateSha256:opened.id,routePin,
      applicationBuild:held.applicationBuild,incumbent:held.cloudflareRouting,recovery:staged.recovery,
      acceptedShells:staged.acceptedShells,acceptedOrigins:staged.acceptedOrigins};
    const {live,recovery}=acceptedBridgeRoutes({mode:'verify-pin',expiredPair,base:config,held,staged,routePin,
      bridge,opened,claim:initial});
    const active={...prior.successor,routingVersion:cloudflareRouteIdentity(live)};
    const routes=()=>inspectLiveGatewayPair(live,recovery,active,expiredPair,publicUntil??(Date.now()+hour),readToken);
    await routes();
    phase='source and serving marker';
    sql=await openPublicationSource(config,env);
    let cursor;
    async function fence(){
      assert.deepEqual(await claim(),initial);
      const status=await observeRenewal(opened,cloud,control,config);
      if(!status.latestIsLive){
        assert.ok(mode.continuation && !closedPages);
        cursor??=await verifyInactiveCursor({env,mode,opened,cloud,config});
        assert.equal(await cloud.readLatestVersion(),inactiveVersion(cursor,active,opened.id).workerVersion);
      }else assert.ok(!cursor&&!mode.continuation);
      check(status.journal==='accepted'&&status.deployed==='successor'&&
        status.certificateMatches&&status.pinnedBindingsVerified&&status.rollbackBindingsVerified&&
        !status.pendingVisibility&&!status.expired);
      await verifyPublicationSource(prior,sql,control);
      return verifyServingCutoverReceipt(catalogue,control,prior);
    }
    const binding=await fence();
    const readQueue=async()=>{
      phase='accepted queue review';
      assert.deepEqual(await fence(),binding);
      return {at:Date.now(),accepted:true,pending:false,live:staged.successor.workers.GATEWAY.version,
        generation:prior.successor.generation,standby:prior.servingRollback.release.generation};
    };
    const progress=label=>{phase=label};
    const quota=()=>readPublicationQuota({...config,analyticsToken:readToken,billingToken:readToken});
    const previousRoutes={CATALOGUE_PRIVATE_ROUTE:JSON.stringify(held),CATALOGUE_STAGED_ROUTES:JSON.stringify(staged),
      CATALOGUE_WITHDRAWAL_ROUTING_SHA256:routePin};
    const options={env,mode,cursor,prior,live,bridge,expiredPair,previousRoutes,cloud,control,config,key,sql,quota,claim,initial,progress};
    if(env.PAIR_PUBLIC_REQUEST)return await publishReviewedArchive(options);
    if(env.PRIVATE_PAIR_REQUEST){
      phase='private staging';
      return await restageHostedPair({env,staged,accountId,active,pages,readQueue,routes,
        quota:()=>readPublicationQuota({...config,analyticsToken:readToken,billingToken:readToken}),
        progress:label=>{phase='staging '+label}});
    }
    phase='signed static checkpoint';
    const proof=await verifyStaticCheckpointIntake(control,active.assetSha256,key,prior.plan.manifest.servingStaticCheckpointSha256);
    check(proof.accepted);
    const receipt={...JSON.parse(initial.receipt),routingVersion:active.routingVersion,
      acceptedGeneration:active.generation,staticCheckpoint:'static-provider-checkpoint-accepted'};
    phase='sealed projection';
    const stage=await verifyFullCatalogueStageReceipt(catalogue,prior.plan.manifest,prior.source);
    const seal=await readServingCatalogueCompletion(catalogue,binding.stage,binding.plan);
    const projection=await readFullCatalogueStage(catalogue,stage);
    phase='offline renderer';
    const rank=(await offlineRanking('renderer',env.ESBUILD_MODULE,true,
      '06e30a21d8942aae696295286e377b32995dd3b08a877d551f027ab416e32c7f')).precomputeRelatedRankings;
    const now=Date.now(),expiresAt=Math.floor((now+24*hour)/60000)*60000;
    phase='reconstruct frozen assets';
    const draft=regenerateHostedPair({prior,receipt,hashes:proof.checkpoint.hashes,stage,seal,projection,
      seed:env.CATALOGUE_PAIR_INVENTORY,rank,now,expiresAt,closedPages,predecessorPages:pages});
    phase='compile private Worker modules';
    const modules=await buildPairModules(draft,env.ESBUILD_MODULE);
    phase='deployed application build';
    const worker=staged.successor.workers.PRIVATE_APPLICATION;
    check(a.APP_BUILD===held.applicationBuild);
    const application=await readApplicationModules({accountId,worker,build:a.APP_BUILD,token:readToken,
      client:cloudFor(worker.name)});
    phase='query and owner projections';
    const encoded=[1,2,3].map(i=>env['CATALOGUE_GENRE_INDEX_'+i]).join('');
    const compile=await preparePairQueries({draft:draft.draft,projection,encoded,esbuildModule:env.ESBUILD_MODULE});
    const start=Math.ceil(now/180000)*180000;
    const last=Math.floor((expiresAt-300000)/180000)*180000;
    const probes=[];
    for(const issued of [start,last])probes.push((await compile(issued)).receipt);
    phase='client runtime readback';
    const runtime=pairedRuntimeReceipts({encoded:env.CATALOGUE_CLIENT_INDEX,build:a.APP_BUILD,
      hashes:proof.checkpoint.hashes,prior,staged,draft:draft.draft});
    phase='page source receipts';
    const feeds=await readPageInputs({project:config.sourceProjectRef,publishableKey:env.CATALOGUE_FEED_PUBLISHABLE_KEY,stage:value=>{phase=value},catalogue,esbuildModule:env.ESBUILD_MODULE});
    phase='isolated page rendering';
    const {full}=mode;
    if(mode.continuation){
      check(cursor && feeds.saved.fetched_at==='2026-12-21T08:55:05.418Z' &&
        digest(feeds.saved.payload)==='73e8145d7d469ccf6fcd4ab5bb39d0c88dc6da5c3f6eaf6058b6b6fa76f417f9');
    }else if(mode.feedSlot)verifyFallbackFeed(mode,feeds.saved);
    else if(mode.slot)check(Date.parse(feeds.saved.fetched_at)>=mode.slot);
    const current=Date.now();
    const first=Math.ceil((current+60000)/180000)*180000;
    const windows=full?coverageWindows({now:current,closedPages,pages,expiresAt,upcoming:feeds.saved.fetched_at,
      calendar:feeds.gxSnapshot.fetched_at,next:feeds.gxSnapshot.next}):[first,first+180000].map(issued=>({issued,expires:issued+300000}));
    const issued=windows[0].issued,batches=[];
    for(let i=0;i<windows.length;i+=12){
      batches.push(detachedRender({modules:application,buildId:a.APP_BUILD,draft:projection,
        release:draft.draft.release,candidate:draft.draft.candidate,ref:config.sourceProjectRef,
        windows:windows.slice(i,i+12),...feeds}));
      // Detached batches block the host event loop. Let pending socket
      // closures and timers run before the next batch and journal read.
      await yieldIO();
      if(i%60===0)console.log('Rendered page intervals',Math.min(i+12,windows.length),windows.length);
    }
    phase='paired query module checks';
    const {build}=await import(pathToFileURL(env.ESBUILD_MODULE).href);
    const sources=runtime.map(({manifest})=>({generation:manifest.generation,build:a.APP_BUILD,
      revision:probes[0].revision,epoch:probes[0].epoch,ordersPin:probes[0].ordersPin,
      count:projection.games.length,certificateExpires:expiresAt,ordersExpire:expiresAt,ownerCards:true}));
    const lanes=await prepareQueryLanes({sources,start:issued,count:windows.length,
      compile:async window=>{
        await yieldIO();
        phase='paired query interval '+((window-issued)/180000);
        return compile(window);
      },
      readVerifiedSources:async()=>{
        await yieldIO();
        phase='paired query journal request';
        const observed=await claim();
        phase='paired query journal equality';
        assert.deepEqual(observed,initial);
        phase='paired query projection digest';
        check(digest(projection)===prior.source.projectionSha256);
        return sources;
      }});
    phase='paired shell packaging';
    const packs=await buildPageLanes({rendered:batches,release:draft.draft.release,lanes,runtime,ranks:feeds.ranks,build});
    const store=privateParts(env.RUNNER_TEMP,env.CATALOGUE_PAIR_STORAGE_KEY,draft.draft.release.generation);
    const rendered={pin:digest(batches.map(b=>b.pin)),windows:windows.length,
      applicationPages:batches[0].applicationPages,cataloguePages:batches[0].cataloguePages,
      issued,expires:windows.at(-1).expires,full,assets:store.assets(packs)};
    const services=[];
    phase='private service packaging';
    for(const [index,lane] of lanes.entries()){
      phase='query build '+index;
      const parts=await compileQueryLane(lane,build,runtime[index].pin);
      const shell=packs[index];
      const release={...draft.draft.release,generation:lane.plan.source.generation};
      phase='account modules '+index;
      const {account,origin}=applicationServices({stage:n=>{phase='isolated public origin '+index+' step '+n},application,buildId:a.APP_BUILD,release,pin:runtime[index].pin,
        project:config.sourceProjectRef,publishableKey:env.CATALOGUE_FEED_PUBLISHABLE_KEY,esbuildModule:env.ESBUILD_MODULE});
      phase='seal application and page Workers '+index;
      const bundleParts={account:store.worker(index+'-account',account),origin:store.worker(index+'-origin',origin),
        shell:store.worker(index+'-shell',shell)};
      phase='seal query Workers '+index;
      for(const [name,part] of Object.entries(parts))bundleParts[name]=store.worker(index+'-'+name.toLowerCase(),part);
      services.push({lease:lane.plan.pin,bundleParts,roles:Object.fromEntries(Object.entries(parts).map(
        ([role,part])=>[role,{pin:part.bundleHash,compressedBytes:part.compressedBytes}]))});
    }
    const result={...draft,modules,probes,rendered,runtime,services,parts:store.receipts(),gxPin:feeds.gxPin,upcomingPin:digest(feeds.saved)};
    phase='final source and route readback';
    await routes();
    assert.deepEqual(await fence(),binding);
    check(!full||(closedPages?rendered.expires>Date.now()+65*60000&&prior.successor.expiresAt>Date.now()+65*60000:
      pages>Date.now()+65*60000&&rendered.expires>pages+hour));
    const sealed=sealPair(result,env.CATALOGUE_PAIR_STORAGE_KEY),resultPin=digest(result);
    openPair(sealed,env.CATALOGUE_PAIR_STORAGE_KEY,resultPin);
    writeFileSync(join(env.RUNNER_TEMP,'paired-draft.bin'),sealed,{flag:'wx',mode:0o600});

    const publicationReceipt={outcome:'prepared-only',...(closedPages&&{closedPages}),predecessor:active.generation,pages,expiresAt,
      generation:result.draft.release.generation,recovery:result.draft.candidate.servingRollback.release.generation,
      resultPin,artifactSha256:hash(sealed),documents:result.draft.release.documents.length,
      panels:result.draft.release.gameApi.length,
      applicationBuild:a.APP_BUILD,applicationModules:application.length,
      rendered:{pin:rendered.pin,application:rendered.applicationPages,catalogue:rendered.cataloguePages,
        windows:rendered.windows,full,expires:rendered.expires,partCount:result.parts.length,upcoming:feeds.saved.fetched_at,calendar:feeds.gxSnapshot.fetched_at},
      servicePins:services.map(s=>s.lease),queryBoundaryPins:probes.map(p=>digest(p)),modulePins:Object.fromEntries(Object.entries(modules).map(([name,module])=>[name,module.contentSha256])),
      reads:budget.usage()};
    phase='sealed release readback';
    const verified=verifyPrivateRelease({directory:env.RUNNER_TEMP,key:env.CATALOGUE_PAIR_STORAGE_KEY,receipt:publicationReceipt,
      expectedBuild:a.APP_BUILD,predecessor:active.generation,pages,sample:!full});
    if(env.PAIR_REUSE_REVIEW){
      phase='private group review';
      const approval=JSON.parse(env.PAIR_REUSE_REVIEW);
      const read=readIsolationApi(accountId,readToken,label=>{phase='private review '+label});
      const {report}=await reviewPairReuse({verified,accountId,read,staged,readQueue,approval});
      publicationReceipt.reuseReview=report;
      publicationReceipt.reads=budget.usage();
    }
    appendFileSync(env.GITHUB_OUTPUT,'prepared=true\n');
    if(mode.leadHours&&env.CATALOGUE_PAIR_POLICY_ENABLED){
      const privateResult=await restageHostedPair({env,staged,accountId,active,pages,readQueue,routes,quota,progress,
        routine:{receipt:publicationReceipt,prior,mode}});
      return await publishVerifiedPair({...options,verified,receipt:publicationReceipt,privatePlan:privateResult.plan,
        receipts:privateResult.receipts,slots:privateResult.slots});
    }
    return publicationReceipt;
  }finally{
    key.fill(0);
    await Promise.all([budget.close(),sql?.end({timeout:2})]);
  }
}

try{console.log(JSON.stringify(await prepare(process.env)))}
catch(error){
  // Report only fixed categories. Never include credentials, responses or assertion arguments.
  const code=error?.cause?.code;
  const reason=['UND_ERR_SOCKET','ECONNRESET','ETIMEDOUT','EPIPE','UND_ERR_CONNECT_TIMEOUT'].includes(code)
    ?code:error?.name==='TimeoutError'?'timeout':error?.name==='D1ReadBudgetError'?'read budget':
    error instanceof assert.AssertionError?'validation':'operation';
  console.error('Protected paired preparation stopped at '+phase+' ('+reason+')');
  process.exitCode=1;
}
