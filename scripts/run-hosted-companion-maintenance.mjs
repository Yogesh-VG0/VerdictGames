import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hourlyPlayersCron, isFreshSlot, matchesSlot, parseUtcMinute } from '../ops/maintenance-cron/slots.mjs';
import { probeDatabase } from './check-maintenance-pressure.mjs';

import { reviewWindow } from './lib/review-rotation.mjs';

const slot = process.env.AUTOMATIC_SLOT;
const time = parseUtcMinute(slot);
const job = process.env.PRIMARY_JOB;
const hour = new Date(time).getUTCHours();
const player = job === 'refresh-player-counts' && matchesSlot(hourlyPlayersCron, time);
const upcoming = job === 'refresh-upcoming-snapshot' && matchesSlot('53 2,8,14,20 * * *', time);
const tasks = [
  ['refresh-steam-reviews', 'scripts/refresh-steam-reviews.mjs',
    player && (reviewWindow(process.env) || (process.env.STEAM_REVIEW_ROTATION!=='auto4' && hour % 6 === 4)) && process.env.CATALOGUE_BOUNDED_STEAM_REVIEWS === 'true'],
  ['steam-score-correction-collect', 'scripts/run-steam-score-correction-queue.mjs',
    player && hour % 6 === 1 && process.env.CATALOGUE_BOUNDED_STEAM_SCORE_CORRECTIONS === 'true'],
  ['seed-curated-lists', 'scripts/seed-curated-lists.mjs',
    upcoming && process.env.CATALOGUE_BOUNDED_CURATION === 'true'],
  ['maintenance-health', 'scripts/maintenance-health.mjs',
    player && hour % 12 === 4 && process.env.CATALOGUE_HOSTED_HEALTH_CHECK === 'true'],
  ['mobile-store-reverify', 'scripts/reverify-mobile-stores.mjs',
    player && hour === 10 && process.env.CATALOGUE_BOUNDED_MOBILE_REVERIFY === 'true'],
].filter(([, , due]) => due);

if (isFreshSlot(slot) && tasks.length) {
  const healthy = await probeDatabase().catch(() => false);
  if (!healthy || !isFreshSlot(slot)) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nCompanion maintenance deferred by the short database health check.\n');
  } else {
    for (const [name, script] of tasks) {
      if (!isFreshSlot(slot)) break;
      // The first two tasks hold the incumbent advisory lock on one
      // connection. Their bounded SQL uses at most one other connection.
      const result = spawnSync(process.execPath, ['--import=./scripts/lib/maintenance-provider-budget.mjs',
        script, '--hosted-bounded'], {
        stdio: 'inherit', timeout: 45_000,
        env: { ...process.env, CATALOGUE_BUDGET_JOB: name,
          SCHEDULER_DB_MAX_CONNECTIONS: ['maintenance-health', 'mobile-store-reverify', 'steam-score-correction-collect'].includes(name) ? '1' : '2' },
      });
      if (result.status !== 0) {
        console.error('::error title=Companion maintenance failed::' + name + ' did not finish successfully');
        process.exitCode = 1;
      }
    }
  }
}
