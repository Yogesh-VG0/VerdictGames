import { vercelRotation, nativeRotationPlan, externalRotationPlan } from './vercel-rotation.mjs';
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { externalOwns, hourlyPlayersCron, matchesSlot, maxSlotAgeMs, parsePlan, parseUtcMinute, recoveryPlayerSlots, slots } from "./slots.mjs";

const allowedJobs = new Set(Object.values(slots).map(([job]) => job));
const publicationCompatibleJobs = new Set([
  "refresh-player-counts", "refresh-trending", "refresh-upcoming-snapshot", "maintenance-health",
]);
const requiredRepo = "Yogesh-VG0/VerdictGames";

const verifiedController = Symbol("verified writer selection");
function publicationAllows(env, job, automatic=false, writerReady=false) {
  if (env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION) {
    // Admitting Vercel enrichment must not enable other source
    // writers. Keep staging identity proposals in the existing snapshot job.
    return publicationCompatibleJobs.has(job) || (automatic && job === 're-enrich' && (writerReady === verifiedController || vercelRotation(env)));
  }
  return env.CATALOGUE_SCOPED_PUBLICATION_HOLD !== "true" || publicationCompatibleJobs.has(job);
}

export async function resolveMaintenance(env, event, now = Date.now(), lookupRunTime = githubRunCreatedAt, writerReady = false) {
  if (env.GITHUB_REPOSITORY !== requiredRepo || env.GITHUB_REF !== "refs/heads/main") {
    return { reason: "Production maintenance requires the default branch in the canonical repository." };
  }
  const dispatch = env.GITHUB_EVENT_NAME === "workflow_dispatch";
  const mode = event.inputs?.mode || "manual";
  const schedulerId = env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID || "";
  const actor = env.GITHUB_ACTOR_ID;
  if (dispatch && mode === "manual") {
    const operators = (env.CATALOGUE_MANUAL_OPERATOR_IDS || "175027490").split(",").map(id => id.trim());
    if (!actor || actor === schedulerId || !operators.includes(actor) ||
        env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_ACTOR || event.inputs?.scheduled_slot_utc ||
        !allowedJobs.has(event.inputs?.job)) {
      return { reason: "Manual dispatch is restricted to an authorized operator and a known job." };
    }
    if ((env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION) &&
        !publicationAllows(env, event.inputs.job)) {
      return { reason: "This manual source writer is not configured for Vercel." };
    }
    if (event.inputs.curated_list) {
      return event.inputs.job === "seed-curated-lists" && env.CATALOGUE_BOUNDED_CURATION === "true" &&
        env.GITHUB_RUN_ATTEMPT === "1" && /^[a-z0-9-]{1,80}$/.test(event.inputs.curated_list) &&
        (!event.inputs.curated_entries || /^[a-z0-9-]{1,100}:[1-9]\d{0,9}(?:,[a-z0-9-]{1,100}:[1-9]\d{0,9}){0,3}$/.test(event.inputs.curated_entries))
        ? { job: "seed-curated-lists" } : { reason: "The requested bounded curated edit is not authorized." };
    }
    if (event.inputs.curated_entries) return { reason: "Reviewed placements require a managed list." };
    if (event.inputs.job === "refresh-steam-reviews" && event.inputs.review_limit === "1" &&
        env.CATALOGUE_BOUNDED_STEAM_REVIEWS === "true" && env.GITHUB_RUN_ATTEMPT === "1") {
      return { job: "refresh-steam-reviews" };
    }
    if (!publicationAllows(env, event.inputs.job)) {
      return { reason: "This job requires the controlled catalogue publication window." };
    }
    return { job: event.inputs.job };
  }
  if (env.GITHUB_RUN_ATTEMPT !== "1" || env.CATALOGUE_CRON_ENABLED !== "true") {
    return { reason: "Automatic maintenance is disabled or this is a rerun." };
  }

  const plan = parsePlan(env.CATALOGUE_EXTERNAL_CRON_PLAN);
  let cron;
  let slot;
  let recoverySlot;
  if (dispatch && mode === "external_cron") {
    if (!/^\d+$/.test(schedulerId) || actor !== schedulerId || (event.inputs?.job && event.inputs.job !== "automatic-slot") ||
        (event.inputs?.review_limit && event.inputs.review_limit !== "25") || event.inputs?.curated_list || event.inputs?.curated_entries ||
        env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_ACTOR) {
      return { reason: "External dispatch credentials or inputs are invalid." };
    }
    slot = parseUtcMinute(event.inputs?.scheduled_slot_utc);
    if (!(now - slot >= 0 && now - slot <= maxSlotAgeMs)) {
      return { reason: "External slot is invalid, expired, or in the future." };
    }
    cron = plan?.schedules.find(schedule => matchesSlot(schedule, slot) && externalOwns(plan, schedule, slot));
  } else if (env.GITHUB_EVENT_NAME === "schedule") {
    cron = event.schedule;
    const handoff = plan?.schedules.includes(cron);
    const candidates = cron === hourlyPlayersCron && !handoff
      ? recoveryPlayerSlots(env.CATALOGUE_RECOVERY_PLAYER_ROTATION_WINDOW)
        .filter(candidate => now >= candidate && now - candidate <= maxSlotAgeMs) : [];
    const nativeRefresh=slots[cron]?.[0]==='re-enrich' && (writerReady === verifiedController || vercelRotation(env));
    if (nativeRefresh && !handoff && !nativeRotationPlan(plan))
      return {reason:'Unknown enrichment schedule ownership.'};
    if (handoff || nativeRefresh) {
      const createdAt = await lookupRunTime(env);
      if (!(now - createdAt >= 0 && now - createdAt <= maxSlotAgeMs)) {
        return { reason: "Scheduled delivery is outside the handoff window." };
      }
      const creationMinute = Math.floor(createdAt / 60_000) * 60_000;
      for (let candidate = creationMinute; now - candidate <= maxSlotAgeMs; candidate -= 60_000) {
        if (matchesSlot(cron, candidate)) {
          slot = candidate;
          break;
        }
      }
      if (slot === undefined || externalOwns(plan, cron, slot)) {
        return { reason: "No recent native-owned slot was found for this schedule." };
      }
    } else if (candidates.length) {
      try {
        const createdAt = await lookupRunTime(env);
        recoverySlot = candidates.find(candidate => createdAt >= candidate && createdAt <= now);
        slot = recoverySlot;
      } catch {
        // The ordinary native job can still run at its full cap.
      }
    }
  }

  if (!cron || !Object.hasOwn(slots, cron)) return { reason: "Automatic source or slot is not approved." };
  const [job, gate] = slots[cron];
  if (gate && env[gate] !== "true") return { reason: `Automatic ${job} is disabled.` };
  if (env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION) {
    // The shared follow-up switch also enables extra Trending jobs. Do
    // not silently add those writes when enabling the second rotation.
    if (gate === 'CATALOGUE_FOLLOWUP_CRON_ENABLED' && job !== 're-enrich')
      return { reason: 'This follow-up slot is outside the Vercel rotation.' };
    if (job === 're-enrich' && (!(dispatch ? externalRotationPlan(plan) : nativeRotationPlan(plan)) ||
        slot === undefined || slot < plan.start))
      return { reason: 'Unqualified Vercel enrichment owner.' };
  }
  if (!publicationAllows(env, job, true, writerReady)) {
    return { reason: "This job requires the controlled catalogue publication window." };
  }
  return { job, slot: slot === undefined ? undefined : new Date(slot).toISOString(),
    ...(recoverySlot !== undefined && { recoverySlot: new Date(recoverySlot).toISOString() }) };
}

async function githubRunCreatedAt(env) {
  const response = await fetch(`https://api.github.com/repos/${requiredRepo}/actions/runs/${env.GITHUB_RUN_ID}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.MAINTENANCE_GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2026-03-10",
    },
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`GitHub run timestamp unavailable (HTTP ${response.status})`);
  return Date.parse((await response.json()).created_at);
}

export function storefrontWriterSlot(job,slot) {
  return job === 'refresh-upcoming-snapshot' && /^\d{4}-\d\d-\d\dT(08|20):53:00[.]000Z$/.test(slot);
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const env = process.env;
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule' && slots[event.schedule]?.[0] === 're-enrich';
  const external = event.inputs?.mode === 'external_cron' &&
    env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID &&
    /T(06|13):47:00[.]000Z$/.test(event.inputs.scheduled_slot_utc);
  let writer;
  if ((scheduled || external) && env.CATALOGUE_VERCEL_ROTATION) {
    const { resolveWriter } = await import('./writer-revision.mjs');
    writer = resolveWriter(env);
  }
  const { job, slot, recoverySlot, reason } = await resolveMaintenance(env,event,Date.now(),githubRunCreatedAt,writer ? verifiedController : false);
  const storefront = storefrontWriterSlot(job,slot) && env.VERDICT_STOREFRONT_ADMISSION;
  if ((job === 're-enrich' || storefront) && env.CATALOGUE_VERCEL_ROTATION) {
    if (storefront) {
      const { resolveWriter } = await import('./writer-revision.mjs');
      writer = resolveWriter(env);
    }
    if (!writer) throw Error('Writer checkout unresolved');
    appendFileSync(env.GITHUB_OUTPUT, 'writer='+writer+'\n');
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `job=${job ?? ""}\nslot=${slot ?? ""}\nrecovery_slot=${recoverySlot ?? ""}\n`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, job ? `### Running \`${job}\`\n` : `${reason}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
