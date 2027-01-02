import test from 'node:test'
import assert from 'node:assert/strict'
import {reportDue, discoveryUnconfirmed} from './observation-week.mjs'
import {firstWeek} from './monitor-data.mjs'

test('wait for settlement, catch up after missed runs, stop after success',()=>{
  assert.equal(reportDue(Date.UTC(2027,0,10,1,59)),false)
  assert.equal(reportDue(Date.UTC(2027,0,10,2),{reported:true}),true)
  assert.equal(reportDue(Date.UTC(2027,0,11,23)),true)
  assert.equal(reportDue(Date.UTC(2027,0,11),{through:'2027-01-09'}),false)
  assert.equal(reportDue(Date.UTC(2027,0,13)),false)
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