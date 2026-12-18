import {createHash} from 'node:crypto';
import {publicShell} from '../edge/public-shell.mjs';
import {verifyQueryPair} from './partition-queries.mjs';
import {shellStore} from './shell-store.mjs';
import {shellPublisher} from './shell-renewal.mjs';
import {publicationAlarm} from './renewal-clock.mjs';
import {shellIdentity,prepareQueryRenewal} from './renew-query-shell.mjs';
import {shellRefreshDue} from './stage-shell-refresh.mjs';

// Private SQLite Durable Object. The protected signer seeds the two slots in
// successor_shell_live and recovery_shell_live. No serving or seed endpoint.
// All object writes before the paired CAS are immutable and independently
// read back. They do not change either live pointer.
const lanes=['successor','recovery'];
const digest=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const identity=pair=>digest(lanes.map(lane=>shellIdentity(pair[lane])));
const dueAt=pair=>Math.max(...lanes.map(lane=>shellRefreshDue(pair[lane])));

function validate(pair) {
  const {successor:a,recovery:b}=pair;
  if(a.source.generation===b.source.generation ||
     !['revision','build','epoch','certificateExpires','ownerCards'].every(k=>a.source[k]===b.source[k]) ||
     !lanes.every(lane=>/^[a-f0-9]{64}$/.test(pair[lane].queries)) ||
     Math.abs(shellRefreshDue(a)-shellRefreshDue(b))>10000)
    throw Error('Incompatible recovery pair');
  return {...pair,queries:digest([a.queries,b.queries])};
}

export function pairedShellRenewal({storage,successor,recovery,verifyPair,alert,initialPair,clock=Date.now}) {
  const sql=storage.sql;
  sql.exec('CREATE TABLE IF NOT EXISTS paired_shell_history(parent TEXT PRIMARY KEY, pin TEXT NOT NULL UNIQUE, successor TEXT NOT NULL, recovery TEXT NOT NULL) WITHOUT ROWID');
  let committing=false;
  const options={successor,recovery};
  const services={};
  for(const lane of lanes) {
    // Reuse the single-release journal schema under two fixed SQL namespaces.
    // Never interpolate receipt data or caller-provided names into SQL.
    const scoped={
      sql:{exec:(statement,...args)=>sql.exec(statement.replace(/\bshell_(live|history|stage)\b/g,lane+'_shell_$1'),...args)},
      transactionSync:fn=>committing?fn():storage.transactionSync(fn)
    };
    services[lane]=shellPublisher({...options[lane],storage:scoped,clock});
  }
  const publisher={
    async readVerifiedActive() {
      const successor=await services.successor.readVerifiedActive();
      const recovery=await services.recovery.readVerifiedActive();
      const pair=validate({successor,recovery});
      if(await verifyPair(structuredClone(pair))!==true)throw Error('Paired authority unavailable');
      for(const lane of lanes) {
        const live=sql.exec('SELECT pin FROM '+lane+'_shell_live WHERE slot=1').toArray()[0];
        if(live?.pin!==shellIdentity(pair[lane]))throw Error('Paired authority changed');
      }
      return pair;
    },
    committed(parent,pin) {
      const row=sql.exec('SELECT successor,recovery FROM paired_shell_history WHERE parent=? AND pin=?',parent,pin).toArray()[0];
      return !!row && digest([row.successor,row.recovery])===parent &&
        lanes.every(lane=>services[lane].committed(row[lane],
          sql.exec('SELECT pin FROM '+lane+'_shell_live WHERE slot=1').toArray()[0]?.pin));
    }
  };

  async function renew({expectedPrevious}) {
    const active=await publisher.readVerifiedActive();
    if(identity(active)!==expectedPrevious)throw Error('Paired pointer drift');
    const commits={};
    for(const lane of lanes) {
      const prepared=await prepareQueryRenewal({publisher:services[lane],clock,expectedPrevious:shellIdentity(active[lane])});
      if(!prepared.commit||prepared.incumbent!==prepared.previous)throw Error('Lane not ready');
      commits[lane]=prepared.commit;
    }
    const target=identity(validate({successor:commits.successor.next,recovery:commits.recovery.next}));
    if(identity(await publisher.readVerifiedActive())!==expectedPrevious)throw Error('Superseded pair');
    try {
      storage.transactionSync(()=>{
        committing=true;
        try {
          for(const lane of lanes)services[lane].compareAndPublish(commits[lane]);
          if(clock()>=Math.min(commits.successor.deadline,commits.recovery.deadline))throw Error('Commit window expired');
          sql.exec('INSERT INTO paired_shell_history VALUES(?,?,?,?)',expectedPrevious,target,
            commits.successor.previous,commits.recovery.previous);
        } finally { committing=false; }
      });
    } catch {
      // A lost response cannot cause a second attempt. The alarm verifies the
      // exact two journal edges and the live pair before rearming.
      if(!publisher.committed(expectedPrevious,target))throw Error('Unknown paired commit');
    }
    return {state:'renewed',target};
  }
  const alarms=publicationAlarm({storage,publisher,alert,clock},identity,dueAt,renew);
  const present=lane=>sql.exec('SELECT pin FROM '+lane+'_shell_live WHERE slot=1').toArray().length;
  const service={
    alarm:alarms.alarm,
    async arm() {
      // Only the operator adapter may load the protected bootstrap receipt.
      // RPC arguments are never used as authority. A crash after insertion
      // resumes through readVerifiedActive, without reseeding either lane.
      if(initialPair && lanes.every(lane=>!present(lane))) {
        const pair=validate(structuredClone(await initialPair()));
        const pin=identity(pair);
        for(const lane of lanes) {
          const receipt=pair[lane];
          if(await options[lane].verifyActive(structuredClone(receipt))!==true)
            throw Error('Unverified initial lane');
          const parts=await services[lane].readVerifiedQueries(receipt);
          const receipts={};
          for(const role of Object.keys(parts)) {
            const part=parts[role];
            receipts[role]=await options[lane].bundles.verifyBundle('initial/'+lane+'/'+role+'/'+part.pin,part);
          }
          if(parts.search.value.generation!==receipt.source.generation||
             parts.search.value.expires>receipt.source.certificateExpires||
             verifyQueryPair(parts,receipts,receipt.source)!==receipt.queries)
            throw Error('Unverified initial queries');
        }
        if(await verifyPair(structuredClone(pair))!==true)throw Error('Unverified initial pair');
        storage.transactionSync(()=>{
          for(const lane of lanes) {
            const receipt=pair[lane];
            if(present(lane)||shellRefreshDue(receipt)<=clock()||
               options[lane].initialFence?.(pin,shellIdentity(receipt))!==true)
              throw Error('Initial pair drift');
            sql.exec('INSERT INTO '+lane+'_shell_live(slot,pin,receipt) VALUES(1,?,?)',
              shellIdentity(receipt),JSON.stringify(receipt));
          }
        });
      }
      return alarms.arm();
    },
    async current(lane) {
      if(!lanes.includes(lane))throw Error('Unknown lane');
      const pair=await publisher.readVerifiedActive();
      const receipt=pair[lane];
      const store=options[lane].privateStore;
      const read=async pin=>{
        const bytes=await store.get(pin);
        if(!(bytes instanceof Uint8Array)||bytes.length>65536||
           createHash('sha256').update(bytes).digest('hex')!==pin)
          throw Error('Invalid stored manifest');
        return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      };
      const application=await read(receipt.application.pin);
      const catalogue=await read(receipt.catalogue.pin);
      publicShell(catalogue,application);
      if(application.generation!==receipt.source.build||catalogue.generation!==receipt.source.generation||
         application.issued>clock()||catalogue.issued>clock()||
         application.expires!==receipt.application.expires||catalogue.expires!==receipt.catalogue.expires||
         catalogue.expires>receipt.source.certificateExpires)
        throw Error('Unexpected shell authority');
      if(lanes.some(name=>sql.exec('SELECT pin FROM '+name+'_shell_live WHERE slot=1').toArray()[0]?.pin!==shellIdentity(pair[name]) ||
         Math.min(pair[name].application.expires,pair[name].catalogue.expires,pair[name].source.certificateExpires)<=clock()))
        throw Error('Superseded or expired pair');
      return {application,catalogue,receipt};
    },
    async page(lane,pin) {
      if(typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))throw Error('Invalid requested digest');
      const {application,catalogue,receipt}=await service.current(lane);
      const page=[...application.pages,...catalogue.pages].find(entry=>entry.hash===pin);
      if(!page||!Number.isSafeInteger(page.size)||page.size<1||page.size>1048576)
        throw Error('Page outside current release');
      const bytes=await options[lane].privateStore.get(pin);
      if(!(bytes instanceof Uint8Array)||bytes.length!==page.size||
         createHash('sha256').update(bytes).digest('hex')!==pin)
        throw Error('Invalid stored page');
      const pair=await publisher.readVerifiedActive();
      if(shellIdentity(pair[lane])!==shellIdentity(receipt)||
         lanes.some(name=>Math.min(pair[name].application.expires,pair[name].catalogue.expires,pair[name].source.certificateExpires)<=clock()))
        throw Error('Page superseded during read');
      return bytes;
    }
  };
  return service;
}

// Instantiate with cloudflare:workers DurableObject and the private adapter
// factory. Bind this namespace only to the release operator and shell services.
// No HTTP endpoint. A previously seeded and verified pair can only be armed once.
export function renewalObject(DurableObject,adapters) {
  return class extends DurableObject {
    #service;
    constructor(ctx,env) {
      super(ctx,env);
      const options=adapters(ctx,env);
      const privateStore=shellStore(ctx.storage);
      this.#service=pairedShellRenewal({...options,
        successor:{...options.successor,privateStore},
        recovery:{...options.recovery,privateStore},
        storage:ctx.storage,clock:Date.now});
    }
    arm(){return this.#service.arm()}
    alarm(){return this.#service.alarm()}
    current(lane){return this.#service.current(lane)}
    page(lane,pin){return this.#service.page(lane,pin)}
  };
}
