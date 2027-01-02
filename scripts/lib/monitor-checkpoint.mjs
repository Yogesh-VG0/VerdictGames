import {createHash} from 'node:crypto'
import {actions} from './autonomy.mjs'

const digest=text=>createHash('sha256').update(text).digest('hex')
const bounded=payload=>typeof payload==='string' && Buffer.byteLength(payload)<=163840
const receipts=['pendingReport','delivery','through','reportFailures','reportAttempt','reportChecked']
const allowed=new Set([...Object.keys(actions),'report'])

// Store only bounded aggregates and delivery provenance. The checkpoint is
// private and independent of GitHub artifact expiry. Never store environment,
// request headers, database connection details or response bodies.
export function encodeCheckpoint(state) {
  const next={at:state.at,bad:state.bad,active:state.active,billing:{at:state.billing?.at}}
  if(!Number.isFinite(Date.parse(next.at)) ||
    ![next.bad,next.active].every(a=>Array.isArray(a)&&a.every(k=>allowed.has(k))))throw Error('Invalid monitor state')
  for(const key of receipts)if(state[key]!==undefined)next[key]=state[key]
  if(next.pendingReport && (typeof next.pendingReport.text!=='string'||
     digest(next.pendingReport.text)!==next.pendingReport.digest))throw Error('Invalid pending report')
  if(next.delivery&&(!/^[1-9]\d{0,18}$/.test(next.delivery.run)||!/^[a-f0-9]{64}$/.test(next.delivery.digest)||
    next.through!=='2027-01-09'||next.pendingReport))throw Error('Invalid delivery')
  for(const key of ['observation','daily']){
    const samples=Object.entries(state[key]??{})
    if(samples.length>(key==='observation'?7:11))throw Error('Unbounded daily samples')
    next[key]=Object.fromEntries(samples.map(([day,{at,sizes,feeds,cpu,discovery}])=>{
      if(!/^\d{4}-\d\d-\d\d$/.test(day)||at?.slice(0,10)!==day)throw Error('Invalid daily sample')
      return [day,{at,sizes,feeds,cpu,discovery}]
    }))
  }
  const payload=JSON.stringify(next)
  if(!bounded(payload))throw Error('Checkpoint too large')
  return {payload,digest:digest(payload)}
}

export function decodeCheckpoint(row) {
  if(!row)return null
  if(!bounded(row.payload)||digest(row.payload)!==row.digest)throw Error('Damaged checkpoint')
  const state=JSON.parse(row.payload)
  if(encodeCheckpoint(state).digest!==row.digest)throw Error('Unknown checkpoint schema')
  return state
}

export function recoverPrior(durable,artifact){
  if(!durable)return artifact??{}
  if(!artifact||Date.parse(artifact.at)<=Date.parse(durable.at))return durable
  // An artifact can be newer after a transient checkpoint write failure.
  // Never regress delivery or forget a staged report after an outage.
  const prior={...artifact}
  if(durable.delivery || (durable.pendingReport&&!artifact.delivery&&
    durable.pendingReport.digest!==artifact.pendingReport?.digest)){
    for(const key of receipts){
      delete prior[key]
      if(durable[key]!==undefined)prior[key]=durable[key]
    }
  }
  if(!prior.delivery&&!prior.pendingReport)
    prior.observation={...durable.observation,...artifact.observation}
  prior.daily={...durable.daily,...artifact.daily}
  return prior
}

async function limit(tx){
  await tx.unsafe("SET LOCAL lock_timeout='150ms'; SET LOCAL statement_timeout='700ms'").simple()
}
export async function readCheckpoint(sql,artifact){
  // Most runs already have the checkpoint in the short-lived artifact.
  // Only fetch the payload when that artifact is stale, missing or different.
  const candidate=artifact?encodeCheckpoint(artifact):null
  return sql.begin('read only',async tx=>{
    await limit(tx)
    const [row]=await tx`SELECT CASE WHEN digest=${candidate?.digest??null} THEN NULL ELSE payload END AS payload,digest
      FROM verdict_monitor.checkpoint WHERE singleton`
    if(row&&row.digest===candidate?.digest)row.payload=candidate.payload
    return {prior:decodeCheckpoint(row),version:row?.digest??null}
  })
}

export async function writeCheckpoint(sql,before,state){
  const {payload,digest}=encodeCheckpoint(state)
  if(before.prior && (Date.parse(state.at)<=Date.parse(before.prior.at) ||
    (before.prior.delivery && state.delivery?.digest!==before.prior.delivery.digest)))
    throw Error('Checkpoint regression')
  await sql.begin(async tx=>{
    await limit(tx)
    const pending=state.pendingReport??before.prior?.pendingReport
    if(pending){
      if(!pending.text || createHash('sha256').update(pending.text).digest('hex')!==pending.digest ||
        (state.delivery&&state.delivery.digest!==pending.digest))throw Error('Report evidence mismatch')
      const saved=await tx`WITH added AS (
        INSERT INTO verdict_monitor.week_report(through_day,body,digest)
        VALUES ('2027-01-09',${pending.text},${pending.digest})
        ON CONFLICT DO NOTHING RETURNING digest
      ) SELECT digest FROM added UNION ALL
        SELECT digest FROM verdict_monitor.week_report WHERE through_day='2027-01-09'`
      if(saved.length!==1||saved[0].digest!==pending.digest)throw Error('Report archive conflict')
    }
    const result=before.version===null?
      await tx`INSERT INTO verdict_monitor.checkpoint(payload,digest) VALUES (${payload},${digest})
        ON CONFLICT DO NOTHING RETURNING digest`:
      await tx`UPDATE verdict_monitor.checkpoint SET payload=${payload},digest=${digest},saved_at=clock_timestamp()
        WHERE singleton AND digest=${before.version} RETURNING digest`
    if(result.length!==1||result[0].digest!==digest)throw Error('Checkpoint changed concurrently')
  })
}
