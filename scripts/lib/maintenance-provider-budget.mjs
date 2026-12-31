import { appendFileSync } from 'node:fs';

// Loaded only by the scheduled worker step. Count fetch attempts, including
// provider retries, without writing credentials, URLs, or response data.
export const providerBudgets = {
  'refresh-upcoming-snapshot': { rawg: 50, steam: 3, igdb: 2, nintendo: 1 },
  're-enrich': { rawg: 50, steam: 40, igdb: 30 },
  'discover-standard': { rawg: 115, steam: 40, igdb: 45 },
  'discover-steam-popular': { rawg: 18, steam: 15, igdb: 12 },
  'discover-deep': { rawg: 22, steam: 16, igdb: 16 },
  'backfill-games': { rawg: 24, steam: 16, igdb: 16 },
  'refresh-trending': { steam: 36, igdb: 6 },
  'refresh-player-counts': { steam: 36 },
  'refresh-steam-reviews': { steam: 25 },
  'steam-score-correction-collect': { steam: 8 },
  'backfill-mobile-ios': { apple: 25 },
};

export function getProvider(input) {
  const host = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname;
  if (host === 'api.rawg.io') return 'rawg';
  if (host === 'api.steampowered.com' || host === 'store.steampowered.com') return 'steam';
  if (host === 'api.igdb.com' || host === 'id.twitch.tv') return 'igdb';
  if (host === 'www.nintendo.com') return 'nintendo';
  if (host === 'itunes.apple.com') return 'apple';
  return 'other';
}

const job = process.env.CATALOGUE_BUDGET_JOB;
import {rawgSlotLimit} from './rawg-allocation.mjs';
import { rotationBudget } from './rotation-budget.mjs';
export const admittedRotation = rotationBudget(process.env);
// Never fall through to a larger legacy discovery budget if the joint
// reservation, slot or ownership proof is missing.
export const sharedRawgLimit = rawgSlotLimit(process.env,job);
const ordinary = job && providerBudgets[job];
// Reuse only the idle discovery allowance during held, claimed slots.
const heldIntake = job==='refresh-upcoming-snapshot' && sharedRawgLimit &&
  process.env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true' && process.env.VERDICT_STOREFRONT_ADMISSION &&
  process.env.CATALOGUE_ROTATION_CLAIMED==='true';
const budget = admittedRotation ?? (sharedRawgLimit ? {...ordinary, rawg:sharedRawgLimit,
  ...(heldIntake && {steam:12,igdb:6,nintendo:3})} : ordinary);
const counts = {};
const blocked = new Set();
const rejectedKeys=new Set();

function attemptLimit(provider) {
  return budget[provider] ?? (provider === 'other' ? 100 : 0);
}

export function hasOptionalMaintenanceFetchCapacity(input, attempts = 1) {
  if (!budget) return true;
  const provider = getProvider(input);
  return (counts[provider] ?? 0) + attempts <= attemptLimit(provider);
}

export function readMaintenanceBudget() {
  return job && providerBudgets[job] ? { ...(sharedRawgLimit && {rawg_slot_limit:sharedRawgLimit}), provider_attempts: { ...counts }, budget_exhausted: [...blocked], ...(rejectedKeys.size && {rejected_keys:[...rejectedKeys]}) } : null;
}

if (budget) {
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const provider = getProvider(input);
    const count = counts[provider] ?? 0;
    if (count >= attemptLimit(provider)) {
      blocked.add(provider);
      throw new Error(`Maintenance request budget reached for ${provider}`);
    }
    counts[provider] = count + 1;
    const response=await baseFetch(input, sharedRawgLimit && provider==='rawg' ? {...init,redirect:'error'} : init);
    if ([401,403].includes(response.status) && ['rawg','igdb'].includes(provider)) {
      console.warn('::warning::Provider authentication rejected for '+provider);
      rejectedKeys.add(provider);
    }
    return response;
  };
  process.on('exit', () => {
    const summary = JSON.stringify({ job, fetchAttempts: counts, budgetExhausted: [...blocked] });
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nProvider attempts: ' + summary + '\n');
    if (blocked.size) process.exitCode ||= 1;
  });
}
