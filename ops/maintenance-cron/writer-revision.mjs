import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { heldVercelFeed } from './vercel-rotation.mjs';

const repo = 'Yogesh-VG0/VerdictGames';
const workflow = '.github/workflows/scheduled-maintenance.yml';
const git = (...args) => execFileSync('git', args, {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']}).trim();

// Resolution is read-only. A successful comparison selects a checkout,
// never grants permission to mutate from a newer working tree.
export function resolveWriter(env, run = git) {
  if (!heldVercelFeed(env) || env.GITHUB_ACTIONS !== 'true') throw Error('Writer gates unavailable');
  const pin = env.CATALOGUE_VERCEL_ROTATION?.split(':')[0];
  if (!/^[a-f0-9]{40}$/.test(pin) || env.CATALOGUE_VERCEL_ROTATION !== pin+':'+env.VERDICT_VERCEL_HOME_CHUNK)
    throw Error('Invalid writer revision');
  if (run('rev-parse','HEAD') !== env.GITHUB_SHA) throw Error('Controller checkout drift');
  if (env.GITHUB_SHA !== pin) {
    run('fetch','--depth=1','--no-tags','--filter=blob:none','https://github.com/'+repo+'.git',pin);
    if (run('rev-parse','FETCH_HEAD') !== pin) throw Error('Wrong writer revision');
    run('diff','--quiet','--no-renames',pin,env.GITHUB_SHA,'--',workflow,
      'ops/maintenance-cron/resolve.mjs','ops/maintenance-cron/vercel-rotation.mjs',
      'ops/maintenance-cron/writer-revision.mjs','ops/maintenance-cron/slots.mjs');
  }
  return pin;
}

export function checkWriter(env, run=git) {
  const pin=env.EXPECTED_WRITER;
  if (!heldVercelFeed(env) || env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_WORKFLOW_REF !== repo+'/'+workflow+'@refs/heads/main' ||
      !/^[a-f0-9]{40}$/.test(pin) || env.CATALOGUE_VERCEL_ROTATION !== pin+':'+env.VERDICT_VERCEL_HOME_CHUNK ||
      run('rev-parse','HEAD') !== pin || run('status','--porcelain','--untracked-files=all'))
    throw Error('Unverified maintenance checkout');
  return pin;
}

export function writerReceipt(job) {
  if (job === 're-enrich') return 'VERIFIED_ENRICHMENT_CHECKOUT';
  if (job === 'refresh-upcoming-snapshot') return 'VERIFIED_STOREFRONT_CHECKOUT';
  throw Error('Unknown writer job');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pin=checkWriter(process.env);
  appendFileSync(process.env.GITHUB_ENV,writerReceipt(process.env.WRITER_JOB)+'='+pin+'\n');
  console.log('Verified writer checkout '+pin+' on controller '+process.env.GITHUB_SHA);
}
