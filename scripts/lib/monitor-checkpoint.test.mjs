import test from 'node:test'
import assert from 'node:assert/strict'
import {readCheckpoint,writeCheckpoint,decodeCheckpoint,encodeCheckpoint,recoverPrior} from './monitor-checkpoint.mjs'
import {reconcileReport,weekSamples} from './observation-week.mjs'
import {firstWeek} from './monitor-data.mjs'

const state={at:'2027-01-10T02:05:00.000Z',bad:['site'],active:['site'],
  daily:{'2027-01-09':{at:'2027-01-09T23:01:00Z',cpu:6.45,sizes:{total:290000000}}}}
const day=86400000
const restored=x=>decodeCheckpoint(encodeCheckpoint(x))
test('trusted checkpoint restores after all artifacts expire, including past January retries',async()=>{
  const old=restored({...state,observation:weekSamples({},state.daily)})
  assert.equal(old.observation['2027-01-09'].cpu,6.45)
  const input={at:Date.parse(state.at),prior:old,run:'101',build:()=> 'ISR writes not measured',stage:()=>{}}
  const pending=restored({...state,...await reconcileReport(input)})
  const prior=recoverPrior(pending,null)
  let stage
  const retry=await reconcileReport({...input,prior,run:'102',at:input.at+130*day,readback:()=>null,
    build:()=>{throw Error('history no longer available')},stage:text=>{stage=text}})
  assert.equal(stage,'ISR writes not measured')
  assert.equal(retry.reportFailures,1)
  const delivery=await reconcileReport({...input,run:'103',prior:restored({...state,...retry}),at:input.at+131*day,
    readback:()=>Buffer.from(stage)})
  assert.equal(delivery.delivery.run,'102')
  const confirmed=restored({...state,...delivery})
  assert.equal(recoverPrior(confirmed,{...state,at:'2027-07-01T00:00:00Z'}).delivery.run,'102')
  assert.deepEqual(await reconcileReport({...input,at:input.at+365*day,prior:confirmed}),delivery)
})
test('checkpoint excludes external data, rejects corruption and preserves pending evidence through startup',async()=>{
  const row=encodeCheckpoint({...state,unrelated:'private',billing:{secret:'private'}})
  assert(!row.payload.includes('private'))
  assert.throws(()=>decodeCheckpoint({...row,payload:row.payload+' '}))
  assert.throws(()=>encodeCheckpoint({...state,active:['unknown']}))
  assert.throws(()=>encodeCheckpoint({...state,pendingReport:{digest:'',text:'corrupt'}}))
  const pending=await reconcileReport({at:Date.parse(state.at),prior:{},run:'15',build:()=> 'waiting',stage:()=>{}})
  const prior=restored({...state,...pending})
  assert.equal(recoverPrior(prior,{...state,at:'2027-01-12T00:00:00Z'}).pendingReport.run,'15')
  assert.deepEqual(recoverPrior(prior,null).active,['site'])
})
test('compare and swap rejects stale jobs and out-of-order overwrites',async()=>{
  let row
  const tx=(q,...args)=>{
    if(q[0].startsWith('SELECT'))return row?[args[0]===row.digest?{digest:row.digest,payload:null}:row]:[]
    if(args[2]!==row?.digest)return []
    row={payload:args[0],digest:args[1]}
    return [row]
  }
  tx.unsafe=()=>({simple:async()=>{}})
  const sql={begin:(...args)=>args.at(-1)(tx)}
  const start=await readCheckpoint(sql)
  await writeCheckpoint(sql,start,state)
  await assert.rejects(writeCheckpoint(sql,start,state),/concurrently/)
  const seen=await readCheckpoint(sql)
  assert.deepEqual(await readCheckpoint(sql,state),seen)
  await assert.rejects(writeCheckpoint(sql,seen,state),/regression/)
  await writeCheckpoint(sql,seen,{...state,at:'2027-01-15T12:00:00Z'})
  await assert.rejects(writeCheckpoint(sql,seen,{...state,at:'2027-01-16T12:00:00Z'}),/concurrently/)
})
test('pruned refresh history cannot be reported as zero',async()=>{
  const tx=()=>[{added:0,refreshed:0,receipts:[]}]
  tx.unsafe=()=>({simple:async()=>{}})
  const sql={begin:(mode,run)=>run(tx)}
  assert((await firstWeek(sql,Date.UTC(2027,3,1))).every(x=>x.refreshed===null))
  assert((await firstWeek(sql,Date.UTC(2027,0,10))).every(x=>x.refreshed===0))
})

test('a verified receipt does not erase the original report when all artifacts expire',async()=>{
  const text='ISR not measured'
  const pending=await reconcileReport({at:Date.parse(state.at),prior:{},run:'123',build:()=>text,stage:()=>{}})
  let archived,mutations=0
  const tx=(q,...args)=>{
    if(q[0].startsWith('WITH added')){
      archived??={body:args[0],digest:args[1]}
      return [archived]
    }
    mutations++
    return [{digest:args[1]}]
  }
  tx.unsafe=()=>({simple:async()=>{}})
  const sql={begin:fn=>fn(tx)}
  const first={...state,...pending}
  await writeCheckpoint(sql,{version:null},first)
  const next=await reconcileReport({at:Date.parse(state.at)+day,prior:first,run:'124',readback:()=>Buffer.from(text)})
  await writeCheckpoint(sql,{prior:first,version:'1'},{...state,...next,at:'2027-01-11T02:05:00Z'})
  assert.equal(archived.body,text)
  assert.equal(archived.digest,next.delivery.digest)
  archived.digest='changed'
  await assert.rejects(writeCheckpoint(sql,{version:null},first),/archive conflict/)
  assert.equal(mutations,2)
})
