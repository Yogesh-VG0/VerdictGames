import { watchPublicHealth } from './public-health-watchdog.mjs';
import { slots, externalOwns, matchesSlot, parsePlan, workflowCron } from "./slots.mjs";
import { dispatchCredential } from "./dispatch-credential.mjs";

const dispatchUrl = "https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/317757346/dispatches";
const maxDispatchAgeMs = 5 * 60_000;
const maxRetryAfterSeconds = 15;

export async function dispatchScheduled(controller, env, {
  send = fetch, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  controller.noRetry();
  if (env.ENABLE_EXTERNAL_CRON !== "true" || controller.cron !== workflowCron) return;
  const scheduledTime = controller.scheduledTime;
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime > now()) return;
  // Hosted Cron reports the trigger within its minute, with seconds and milliseconds.
  const time = Math.floor(scheduledTime / 60_000) * 60_000;
  const age = now() - time;
  if (age < 0 || age > maxDispatchAgeMs) return;
  // Use an existing idle trigger for a second observation, never for
  // replay. Reserved maintenance slots keep priority even if disabled.
  const minute = new Date(time).getUTCMinutes();
  // The 03:37 discovery slot owns its entire tick. Observe at 03:29 instead.
  if (minute === (new Date(time).getUTCHours() === 3 ? 29 : 37) &&
      ['observe', 'enabled'].includes(env.PUBLIC_HEALTH_WATCHDOG) &&
      !Object.keys(slots).some(cron => matchesSlot(cron, time))) {
    return watchPublicHealth(env, { send, now, deadline: time + maxDispatchAgeMs });
  }
  // An idle tick only. GitHub serializes refreshes and the publisher checks
  // the current UTC day's committed receipt before processing a fallback.
  if (minute===9 && new Date(time).getUTCHours()===14 &&
      env.DISCOVERY_FALLBACK==='enabled' &&
      !Object.keys(slots).some(cron => matchesSlot(cron,time))) {
    const token = await dispatchCredential(env,send,now);
    if (!token || now()-time>maxDispatchAgeMs) throw new Error('Discovery dispatch unavailable');
    const response=await send(dispatchUrl.replace('317757346','discovery.yml'),{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','User-Agent':'VerdictGames-maintenance-cron'},
      body:JSON.stringify({ref:'main',inputs:{fallback_day:new Date(time).toISOString().slice(0,10)}}),
    });
    await response.body?.cancel();
    if (![200,204].includes(response.status))throw new Error('Discovery dispatch HTTP '+response.status);
    return;
  }
  const plan = parsePlan(env.CATALOGUE_EXTERNAL_CRON_PLAN);
  const cron = plan?.schedules.find(schedule => matchesSlot(schedule, time));
  if (!externalOwns(plan, cron, time)) return;
  const dispatchToken = await dispatchCredential(env, send, now);
  if (!dispatchToken) throw new Error("GitHub dispatch secret is missing");
  if (now() - time > maxDispatchAgeMs) return;

  const slot = new Date(time).toISOString();
  const request = () => send(dispatchUrl, {
    method: "POST",
    // Workers rejects redirect:"error" before sending. Refuse 3xx below.
    redirect: "manual",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${dispatchToken}`,
      "Content-Type": "application/json",
      "User-Agent": "VerdictGames-maintenance-cron",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: JSON.stringify({ ref: "main", inputs: { mode: "external_cron", scheduled_slot_utc: slot } }),
    signal: AbortSignal.timeout(12_000),
  });

  let response;
  try {
    response = await request();
    const retryAfter = response.headers.get("Retry-After");
    if (response.status === 429 && /^\d+$/.test(retryAfter ?? "")) {
      const seconds = Math.max(1, Number(retryAfter));
      if (seconds <= maxRetryAfterSeconds && now() + seconds * 1000 - time <= maxDispatchAgeMs) {
        await response.body?.cancel();
        await wait(seconds * 1000);
        if (now() - time <= maxDispatchAgeMs) response = await request();
      }
    }
  } catch {
    throw new Error(`GitHub dispatch outcome unknown at ${slot}`);
  }
  if (response.status !== 200 && response.status !== 204) {
    await response.body?.cancel();
    throw new Error("GitHub dispatch HTTP " + response.status + " at " + slot);
  }
  // GitHub may return a run ID. Its absence cannot justify replaying the slot.
  let runId;
  const length = Number(response.headers.get("Content-Length"));
  if (response.status === 200 && length > 0 && length <= 4096) {
    const receipt = await response.json().catch(() => null);
    if (Number.isSafeInteger(receipt?.workflow_run_id) && receipt.workflow_run_id > 0) runId = receipt.workflow_run_id;
  } else {
    await response.body?.cancel();
  }
  console.info(JSON.stringify({ outcome: "dispatch-accepted", slot, status: response.status, runId }));
}

export default {
  scheduled(controller, env) {
    return dispatchScheduled(controller, env);
  },
};
