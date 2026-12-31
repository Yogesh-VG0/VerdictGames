import { refreshReference } from './lib/purchaser-reference.mjs';
import assert from 'node:assert/strict';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { hasOptionalMaintenanceFetchCapacity, readMaintenanceBudget } from './lib/maintenance-provider-budget.mjs';
import { collectSteamScoreCorrections, readSteamScoreCorrectionProgress, seedSteamScoreCorrections } from './lib/steam-score-correction-queue.mjs';
import { finishRun, startRun } from './lib/scheduler-logger.mjs';
import { isFreshSlot } from '../ops/maintenance-cron/slots.mjs';

const job = 'steam-score-correction-collect';
const slot = process.env.AUTOMATIC_SLOT;
assert.ok(process.env.CATALOGUE_BOUNDED_STEAM_SCORE_CORRECTIONS === 'true' &&
  process.env.CATALOGUE_BUDGET_JOB === job && readMaintenanceBudget() && isFreshSlot(slot),
'The Steam correction collector requires an admitted maintenance slot and provider budget');
const sql = connectDb(job);
const deadline = Date.now() + 43_000;
const canariesOnly = process.env.CATALOGUE_STEAM_CORRECTION_CANARIES_ONLY === 'true';
let run;
try {
  run = await startRun(sql, job, { nominal_slot: slot }, { strict: true });
  const purchaser = await refreshReference(sql, () => Date.now() < deadline - 17_000 && isFreshSlot(slot)
    && hasOptionalMaintenanceFetchCapacity('https://api.steampowered.com', 1)).catch(() => 'unavailable');
  console.log(JSON.stringify({ purchaser }));
  const seed = await seedSteamScoreCorrections(sql, { canariesOnly });
  const collection = await collectSteamScoreCorrections(sql, {
    canariesOnly,
    hasCapacity: () => hasOptionalMaintenanceFetchCapacity('https://api.steampowered.com', 2),
    canStart: () => Date.now() < deadline - 17_000 && isFreshSlot(slot),
  });
  const progress = await readSteamScoreCorrectionProgress(sql);
  await finishRun(sql, run.id, { rows_scanned: collection.scanned, rows_created: seed.queued,
    rows_updated: collection.prepared, rows_skipped: collection.scanned - collection.prepared,
    metadata: { nominal_slot: slot, seed, collection, progress }, strict: true });
  console.log(JSON.stringify({ seed, collection, progress }));
} catch (error) {
  if (run) await finishRun(sql, run.id, { outcome: 'error', error_message: 'Steam correction collection stopped' }).catch(() => {});
  throw error;
} finally {
  await closeDb(sql, job);
}
