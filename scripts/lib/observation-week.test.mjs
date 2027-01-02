import test from 'node:test'
import assert from 'node:assert/strict'
import {reportDue, discoveryUnconfirmed, reconcileReport, renderWeek, weekSamples} from './observation-week.mjs'
import {firstWeek} from './monitor-data.mjs'

test('wait for settlement, catch up after missed runs, stop after success',()=>{
  assert.equal(reportDue(Date.UTC(2027,0,10,1,59)),false)
  assert.equal(reportDue(Date.UTC(2027,0,10,2),{reported:true}),true)
  assert.equal(reportDue(Date.UTC(2027,0,11,23)),true)
  assert.equal(reportDue(Date.UTC(2027,0,11),{through:'2027-01-09'}),true) // legacy flag lacks delivery evidence
  assert.equal(reportDue(Date.UTC(2027,0,13)),true)
  for(const discovery of [undefined,null,-1,25]) assert(discoveryUnconfirmed({discovery}))
  assert(!discoveryUnconfirmed({discovery:24}))
})

test('seven bounded read-only windows, missing receipts stay missing',async()=>{
  const windows=[]
  const tx=(_query,...params)=>{
    windows.push([...new Set(params.map(x=>x.toISOString()))])
    return [{added:0,refreshed:0,receipts:[]}]
  }
  tx.unsafe=()=>({simple:async()=>{}})
  const rows=await firstWeek({begin:(mode,run)=>{assert.equal(mode,'read only');return run(tx)}})
  assert.equal(rows.length,7)
  for(const [i,row] of rows.entries()){
    assert.equal(row.date,'2027-01-0'+(i+3))
    assert(row.missed.length>0)
    assert.deepEqual(windows[i],[3+i,4+i].map(d=>new Date(Date.UTC(2027,0,d)).toISOString()))
  }
})
test('a failed upload reuses the exact report until a trusted byte-for-byte readback',async()=>{
  let builds=0
  const uploads=[]
  const input={at:Date.UTC(2027,0,10,2),prior:{},run:'111',readback:async()=>null,
    build:async()=>{builds++;return 'report'},stage:text=>uploads.push(text)}
  let state=await reconcileReport(input)
  assert.equal(state.through,undefined)
  for(const [run,readback] of [['222',()=>null],['333',()=>Buffer.from('wrong')],['444',()=>{throw Error('API failure')}]]) {
    state=await reconcileReport({...input,run,prior:state,readback})
    assert.equal(state.through,undefined)
  }
  assert.equal(state.reportFailures,3)
  const delivered=await reconcileReport({...input,run:'555',prior:state,readback:id=>{
    assert.equal(id,'444')
    return Buffer.from('report')
  }})
  assert.deepEqual(uploads,['report','report','report','report'])
  assert.equal(delivered.through,'2027-01-09')
  assert.equal(delivered.delivery.run,'444')
  assert(!delivered.pendingReport)
  assert.deepEqual(await reconcileReport({...input,at:Date.UTC(2027,4,2),prior:delivered}),delivered)
  assert.equal(builds,1)
})

test('past January 12 a missed report recovers with no deadline and bounded generation retries',async()=>{
  const at=Date.UTC(2027,0,14)
  let calls=0
  const failure={at,prior:{},run:'121',build:()=>{calls++;throw Error('db timeout')},stage:()=>{}}
  const failed=await reconcileReport(failure)
  assert.equal(failed.reportFailures,1)
  const held=await reconcileReport({...failure,at:at+3600000,prior:failed})
  assert.equal(held.reportFailures,1)
  assert.equal(calls,1)
  const again=await reconcileReport({...failure,at:at+86400000,prior:held})
  assert.equal(again.reportFailures,2)
  assert.equal(calls,2)
  const success=await reconcileReport({...failure,at:Date.UTC(2027,1,14),prior:again,build:()=> 'known'})
  assert.equal(success.through,undefined)
  const final=await reconcileReport({...failure,at:Date.UTC(2027,1,14,1),prior:success,readback:()=>Buffer.from('known')})
  assert.equal(final.through,'2027-01-09')
})

test('pending daily samples survive rolling eviction, ISR and missing measurements remain explicit',()=>{
  const days=Array.from({length:7},(_,i)=>({date:'2027-01-0'+(3+i),added:0,refreshed:0,missed:[],reviews:[]}))
  const start={'2027-01-03':{sizes:{total:1000000},cpu:7.99},'2027-01-02':{}}
  const end={'2027-01-09':{sizes:{total:1000023}}}
  const samples=weekSamples(weekSamples({},start),end)
  assert.deepEqual(Object.keys(samples),['2027-01-03','2027-01-09'])
  const text=renderWeek(days,samples)
  assert.match(text,/ISR writes not measured/)
  assert.match(text,/7\.99/)
  assert.match(text,/"total":23/)
  assert.match(text,/daily discovery unconfirmed/)
  assert.throws(()=>renderWeek(days.slice(1),samples),/Missing observation/)
})
