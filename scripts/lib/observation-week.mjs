import {createHash} from 'node:crypto'
import {reviewLines} from './steam-week.mjs'

// The production release landed partway through January 2 UTC.
export const firstDay = Date.UTC(2027, 0, 3)
export const dayMs = 86400000
export const lastDay = firstDay + 6 * dayMs
const through = '2027-01-09'
const settled = lastDay + dayMs + 2 * 3600000
const digest = text => createHash('sha256').update(text).digest('hex')
const runId = value => typeof value==='string' && /^[1-9]\d{0,18}$/.test(value)
const proof = value => runId(value?.run) && /^[a-f0-9]{64}$/.test(value.digest)
const confirmed = prior => prior?.through===through && proof(prior.delivery)

export function reportDue(at, prior) {
  return at >= settled && !confirmed(prior)
}

export function discoveryUnconfirmed(sample) {
  return !Number.isFinite(sample?.discovery) || sample.discovery < 0 || sample.discovery > 24
}

// Preserve seven small daily samples across failed queries and long retry windows.
export function weekSamples(previous, daily) {
  const samples={}
  for(let t=firstDay;t<=lastDay;t+=dayMs){
    const day=new Date(t).toISOString().slice(0,10)
    const entry=daily[day]??previous?.[day]
    if(entry) samples[day]=entry
  }
  return samples
}

export function renderWeek(week,samples) {
  if(week.length!==7 || week.some((r,i)=>r.date!==new Date(firstDay+i*dayMs).toISOString().slice(0,10)))
    throw Error('Missing observation dates')
  const lines=['# January 3–9 operating report','','| UTC | Games added | Full refreshes | Missing successful slots | CPU s/h, trailing day | Database MB | Feed ages, hours |',
    '|---|---:|---:|---|---:|---:|---|']
  for(const r of week){
    const s=samples[r.date]
    const missed=[...r.missed]
    if(discoveryUnconfirmed(s)) missed.push('daily discovery unconfirmed')
    lines.push('| '+[r.date,r.added??'not measured',r.refreshed??'not measured',missed.join(', ')||'none',s?.cpu?.toFixed(2)??'not measured',
      Number.isFinite(s?.sizes?.total)?(s.sizes.total/1e6).toFixed(2):'not measured',s?.feeds?JSON.stringify(s.feeds):'not measured'].join(' | ')+' |')
  }
  const start=samples[week[0].date]?.sizes,end=samples[through]?.sizes
  const growth=start&&end?Object.fromEntries(Object.entries(end).map(([k,v])=>[k,Number.isFinite(start[k])?v-start[k]:'not measured'])):'not measured'
  lines.push('','ISR writes not measured by the billing client.','Database growth by table between first and last daily samples (bytes)',JSON.stringify(growth))
  lines.push(...reviewLines(week))
  return lines.join('\n')
}

// An upload request is not a receipt. Recheck the immutable artifact from its
// trusted source run before setting through. Reuse the same bytes after upload
// failures so reconciliation does not depend on historical database retention.
export async function reconcileReport({at,prior,run,readback,build,stage}) {
  if(confirmed(prior)) return {through,delivery:prior.delivery}
  if(!reportDue(at,prior)) return {}
  if(!runId(run)) throw Error('Invalid monitor run')
  const pending=prior.pendingReport
  const elapsed=Number(at)-Date.parse(prior.reportAttempt)
  const cooldown=at>=lastDay+4*dayMs && elapsed>=0 && elapsed<dayMs
  if(cooldown && prior.reportChecked)
    return {reportAttempt:prior.reportAttempt,reportFailures:prior.reportFailures,reportChecked:true,pendingReport:pending}
  const reusable=proof(pending) && typeof pending.text==='string' && digest(pending.text)===pending.digest
  if(reusable) {
    try {
      const bytes=await readback(pending.run)
      if(Buffer.isBuffer(bytes) && digest(bytes)===pending.digest)
        return {through,delivery:{run:pending.run,digest:pending.digest}}
    } catch { /* Continue to a bounded retry. */ }
  }
  const failures=(prior.reportFailures??0)+Number(Boolean(pending && !prior.reportChecked))
  const active={reportFailures:failures,reportAttempt:prior.reportAttempt,pendingReport:reusable?pending:undefined}
  // Preserve the initial rapid retry cadence, then allow one retry per 24h.
  if(cooldown) return {...active,reportChecked:true}
  active.reportAttempt=new Date(at).toISOString()
  try {
    const text=reusable?pending.text:await build()
    if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>80000) throw Error('Invalid observation report')
    active.pendingReport={run,digest:digest(text),text}
    await stage(text)
  } catch {
    active.reportFailures=(prior.reportFailures??0)+1
    active.reportError=true
    active.reportChecked=true
  }
  return active
}
