import { setTimeout as delay } from 'node:timers/promises';
import { healthFetch } from './health-fetch.mjs';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { observeVercel, deliveryFailure } from './observe-vercel.mjs';

// Time the existing three probes. Never record a request path, response header,
// body, credential or provider trace ID in this public repository's logs.
export async function measuredObservation(options, send = healthFetch, now = () => performance.now(), wait = delay) {
  const names = ['home','detail','anonymous'];
  const headersMs = {};
  let i = 0;
  const sample = await observeVercel({...options, confirmStale: async () => {
    await wait(8000);
    i = 0;
  }, send: async (url, init) => {
    const start = now();
    const response = await send(url,init);
    const duration = Math.round(now()-start);
    if (!Number.isSafeInteger(duration) || duration < 0 || i >= names.length) throw Error('Invalid sample');
    // Keep first-response latency even if ISR required confirmation.
    headersMs[names[i++]] ??= duration;
    return response;
  }});
  if (i !== names.length) throw Error('Incomplete sample');
  return {...sample,headersMs};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sample = await measuredObservation({chunk:process.env.VERDICT_VERCEL_HOME_CHUNK,
      policy:process.env.CATALOGUE_PAIR_POLICY_ENABLED, expectedBuild:process.env.EXPECTED_APPLICATION_BUILD});
    console.log('Verified Vercel observation '+JSON.stringify(sample));
    if (process.env.RECORD_TIMING === '1')
      writeFileSync('timing-current.json',JSON.stringify(sample),{flag:'wx'});
    const slow = Object.entries(sample.headersMs).filter(([,ms])=>ms>1500);
    if (slow.length) console.log('::warning title=Slow public response::'+
      slow.map(([name,ms])=>name+' '+ms+' ms to headers').join(', '));
  } catch (error) {
    console.error('::error::Vercel delivery failed during ' + deliveryFailure(error));

    process.exitCode = 1;
  }
}
