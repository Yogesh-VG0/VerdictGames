import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { resolveMaintenance } from "./resolve.mjs";
import { dispatchScheduled } from "./worker.mjs";
import { dispatchCredential } from "./dispatch-credential.mjs";
import { externalOwns, isFreshSlot, isRoutinePublicationSlot, matchesSlot, parsePlan, slots, workflowCron } from "./slots.mjs";
import { handoffSchedules, preparePlan } from "./prepare-plan.mjs";
import { firstScheduledMeter } from "./steam-meter.mjs";

test("rollover meter recovers a missing dispatch only and fails closed on ambiguous history", async () => {
  const env = { GITHUB_RUN_ID: "52", GITHUB_RUN_NUMBER: "9", GITHUB_RUN_ATTEMPT: "1",
    GITHUB_EVENT_NAME: "schedule", STEAM_SCHEDULE_READ_TOKEN: "test" };
  const intent = { start: "2026-12-14T00:05:00Z", until: "2026-12-14T01:00:00Z" };
  const run = { event: "schedule", id: 52, run_number: 9, created_at: "2026-12-14T00:32:02Z" };
  const check = (runs, total = runs.length) => firstScheduledMeter(env, intent, async (url, options) => {
    assert.equal(url.searchParams.get("created"), "2026-12-14");
    assert.equal(url.searchParams.get("event"), "schedule");
    assert.equal(options.redirect, "error");
    return Response.json({ total_count: total, workflow_runs: runs });
  });
  assert.equal(await check([run]), true);
  assert.equal(await check([run, { ...run, id: 51, run_number: 8, conclusion: "failure" }]), false);
  assert.equal(await check([{ ...run, id: 53, run_number: 10 }, run]), true);
  await assert.rejects(check([run], 2), /Incomplete/);
  await assert.rejects(check([{ ...run, id: 51 }]), /Unconfirmed/);
  await assert.rejects(check([{ ...run, created_at: intent.until }]), /Unconfirmed/);
  await assert.rejects(firstScheduledMeter(env, intent, async () => new Response("", { status: 503 })), /unavailable/);
  assert.equal(await firstScheduledMeter({ ...env, GITHUB_RUN_ATTEMPT: "2" }, intent, assert.fail), false);
});
import { expectedClaims, readClaimAudit } from "./audit-slots.mjs";

const now = Date.parse("2026-11-25T06:48:00.000Z");
const slot = "2026-11-25T06:47:00.000Z";
const essential = "47 6 * * *";
const player = "13 1-11,13-23 * * *";

test('new routine publication uses four fresh player slots and leaves discovery slots separate', () => {
  const minutes = Array.from({ length: 24 * 60 }, (_, minute) => Date.UTC(2026, 11, 9, 0, minute));
  const eligible = minutes.filter(time => isRoutinePublicationSlot(new Date(time).toISOString(), time + 5 * 60_000));
  assert.deepEqual(eligible.map(time => new Date(time).getUTCHours()), [1, 7, 13, 19]);
  assert.ok(eligible.every(time => matchesSlot(player, time)));
  const first = new Date(eligible[0]).toISOString();
  assert.equal(isRoutinePublicationSlot(first, eligible[0] - 1), false);
  assert.equal(isRoutinePublicationSlot(first, eligible[0] + 31 * 60_000), false);
});

const handover = JSON.stringify({ from: slot, schedules: [essential, player] });
const common = {
  GITHUB_REPOSITORY: "Yogesh-VG0/VerdictGames", GITHUB_REF: "refs/heads/main",
  GITHUB_RUN_ATTEMPT: "1", CATALOGUE_CRON_ENABLED: "true",
  CATALOGUE_EXTERNAL_CRON_ACTOR_ID: "123", GITHUB_ACTOR_ID: "123",
  GITHUB_ACTOR: "test-bot", GITHUB_TRIGGERING_ACTOR: "test-bot",
};
const external = { ...common, GITHUB_EVENT_NAME: "workflow_dispatch", CATALOGUE_EXTERNAL_CRON_PLAN: handover };
const native = { ...common, GITHUB_EVENT_NAME: "schedule" };
const dispatch = (inputs = {}) => ({ inputs: { mode: "external_cron", scheduled_slot_utc: slot, ...inputs } });
const config = new URL("../../.github/workflows/scheduled-maintenance.yml", import.meta.url);

test("the hosted dispatcher can use an installation token restricted to this repository", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { GITHUB_DISPATCH_APP_CLIENT_ID: "test_app_client", GITHUB_DISPATCH_APP_INSTALLATION_ID: "12345",
    GITHUB_DISPATCH_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs8" }),
    GITHUB_ACTIONS_DISPATCH_TOKEN: "fixture-must-not-be-used" };
  const request = async (url, options) => {
    assert.equal(url, "https://api.github.com/app/installations/12345/access_tokens");
    assert.equal(options.redirect, "manual");
    assert.deepEqual(JSON.parse(options.body), { repository_ids: [1171551215], permissions: { actions: "write" } });
    const [header, payload, signature] = options.headers.Authorization.slice(7).split(".");
    assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url")), { iat: now / 1000 - 60, exp: now / 1000 + 300, iss: env.GITHUB_DISPATCH_APP_CLIENT_ID });
    assert.ok(verify("sha256", Buffer.from(header + "." + payload), publicKey, Buffer.from(signature, "base64url")));
    return Response.json({ token: "fixture", expires_at: new Date(now + 3_600_000).toISOString(),
      permissions: { actions: "write" }, repositories: [{ id: 1171551215 }] }, { status: 201 });
  };
  assert.equal(await dispatchCredential(env, request, () => now), "fixture");
  await assert.rejects(dispatchCredential({ ...env, GITHUB_DISPATCH_APP_INSTALLATION_ID: "" }, request, () => now), /incomplete/);
  await assert.rejects(dispatchCredential(env, async () => Response.json({ token: "out-of-scope", repositories: [] }, { status: 201 }), () => now), /scope/);
  await assert.rejects(dispatchCredential(env, async () => Response.redirect("https://example.invalid"), () => now), /HTTP 302/);
});

test("maintains every native schedule and checks every automatic job gate", async () => {
  assert.deepEqual([...readFileSync(config, "utf8").matchAll(/- cron: "([^"]+)"/g)].map(match => match[1]), Object.keys(slots));
  for (const [schedule, [job, gate]] of Object.entries(slots)) {
    if (gate) assert.equal((await resolveMaintenance(native, { schedule }, now)).job, undefined);
    assert.equal((await resolveMaintenance({ ...native, [gate]: "true" }, { schedule }, now)).job, job);
  }
  assert.equal((await resolveMaintenance({ ...native, CATALOGUE_CRON_ENABLED: "false" }, { schedule: essential }, now)).job, undefined);
});

test("independent catalogue health runs on a native schedule without a maintenance claim", () => {
  const health = readFileSync(new URL("../../.github/workflows/catalogue-health.yml", import.meta.url), "utf8");
  const schedules = [...health.matchAll(/- cron: "([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(schedules, ["37 15 * * *"]);
  assert.ok(schedules.every(cron => !Object.hasOwn(slots, cron)));
  assert.match(health, /on:\r?\n  workflow_dispatch:\r?\n  schedule:/);
  assert.match(health, /github\.repository == 'Yogesh-VG0\/VerdictGames' && github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(health, /inputs:|resolve\.mjs|claim\.mjs|CATALOGUE_EXTERNAL_CRON_PLAN/);
  assert.match(health, /run: node scripts\/maintenance-health\.mjs/);
  const successor = readFileSync(new URL("../../.github/workflows/scheduled-maintenance.yml", import.meta.url), "utf8");
  for (const workflow of [health, successor]) {
    assert.match(workflow, /^\s*run: xvfb-run -a node scripts\/check-game-route-health\.mjs\s*$/m);
  }
});

test("a scoped publication hold leaves existing player ownership intact and blocks catalogue writers", async () => {
  const hold = { CATALOGUE_SCOPED_PUBLICATION_HOLD: "true" };
  const safe = new Set(["refresh-player-counts", "refresh-trending", "refresh-upcoming-snapshot", "maintenance-health"]);
  for (const [schedule, [job, gate]] of Object.entries(slots)) {
    const result = await resolveMaintenance({ ...native, ...hold, [gate]: "true" }, { schedule }, now);
    assert.equal(result.job, safe.has(job) ? job : undefined);
  }
  const manual = { ...external, ...hold, GITHUB_ACTOR_ID: "175027490" };
  assert.equal((await resolveMaintenance(manual, { inputs: { job: "discover-standard" } }, now)).job, undefined);
  assert.equal((await resolveMaintenance(manual, { inputs: { job: "refresh-player-counts" } }, now)).job, "refresh-player-counts");
  assert.equal((await resolveMaintenance({ ...external, ...hold }, dispatch(), now)).job, undefined);
});

test("resolves only the two approved native recovery slots for an ordinary durable claim", async () => {
  const first = "2026-11-25T07:13:00.000Z";
  const second = "2026-11-25T08:13:00.000Z";
  const env = { ...native, CATALOGUE_PLAYER_CRON_ENABLED: "true",
    CATALOGUE_RECOVERY_PLAYER_ROTATION_WINDOW: first + "/" + second };
  for (const expected of [first, second]) {
    const current = Date.parse(expected) + 60_000;
    assert.deepEqual(await resolveMaintenance(env, { schedule: player }, current, async () => current),
      { job: "refresh-player-counts", slot: expected, recoverySlot: expected });
  }
  const expired = Date.parse(second) + 31 * 60_000;
  assert.deepEqual(await resolveMaintenance(env, { schedule: player }, expired),
    { job: "refresh-player-counts", slot: undefined });
  const current = Date.parse(first) + 60_000;
  assert.deepEqual(await resolveMaintenance(env, { schedule: player }, current, async () => { throw Error("lookup"); }),
    { job: "refresh-player-counts", slot: undefined });
  assert.equal((await resolveMaintenance(env, { schedule: essential }, current)).recoverySlot, undefined);
});

test("selects exact UTC weekdays and keeps Worker trigger minutes aligned", () => {
  const start = Date.parse("2026-11-22T00:00:00Z");
  let matched = 0;
  for (let minute = 0; minute < 7 * 24 * 60; minute++) {
    const time = start + minute * 60_000;
    const schedules = Object.keys(slots).filter(cron => matchesSlot(cron, time));
    assert.ok(schedules.length <= 1);
    if (schedules.length === 1) {
      matched++;
      assert.ok(matchesSlot(workflowCron, time));
    }
  }
  assert.equal(matched, 245);
  assert.ok(matchesSlot("29 5 * * 2", Date.parse("2026-11-24T05:29:00Z")));
  assert.ok(!matchesSlot("29 5 * * 2", Date.parse("2026-11-27T05:29:00Z")));
});

test("enforces source ownership, external identity and age, and manual authorization", async () => {
  const allow = await resolveMaintenance(external, dispatch({ job: "automatic-slot" }), now);
  assert.deepEqual(allow, { job: "re-enrich", slot });
  const rejects = [
    [{ ...external, CATALOGUE_CRON_ENABLED: "false" }, dispatch()],
    [{ ...external, GITHUB_ACTOR_ID: "124" }, dispatch()],
    [{ ...external, GITHUB_RUN_ATTEMPT: "2" }, dispatch()],
    [{ ...external, GITHUB_REF: "refs/heads/old" }, dispatch()],
    [external, dispatch({ mode: "manual", job: "re-enrich", scheduled_slot_utc: "" })],
    [external, dispatch({ scheduled_slot_utc: "2026-11-24T06:47:00.000Z" })],
    [external, dispatch({ scheduled_slot_utc: "2026-11-25T07:13:00.000Z" })],
    [external, dispatch({ scheduled_slot_utc: "2026-11-25T06:46:00.000Z" })],
    [external, dispatch({ job: "re-enrich" })],
    [external, dispatch({ review_limit: "100" })],
  ];
  for (const args of rejects) assert.equal((await resolveMaintenance(...args, now)).job, undefined);
  const later = Date.parse("2026-11-25T07:14:00Z");
  const playerEvent = dispatch({ scheduled_slot_utc: "2026-11-25T07:13:00.000Z" });
  assert.equal((await resolveMaintenance(external, playerEvent, later)).job, undefined);
  assert.equal((await resolveMaintenance({ ...external, CATALOGUE_PLAYER_CRON_ENABLED: "true" }, playerEvent, later)).job, "refresh-player-counts");

  const active = { ...native, CATALOGUE_EXTERNAL_CRON_PLAN: handover };
  assert.equal((await resolveMaintenance(active, { schedule: essential }, now, async () => now)).job, undefined);
  const end = JSON.stringify({ from: "2026-11-24T00:00:00.000Z", until: slot, schedules: [essential] });
  assert.deepEqual(await resolveMaintenance({ ...active, CATALOGUE_EXTERNAL_CRON_PLAN: end }, { schedule: essential }, now, async () => now), allow);
  assert.equal((await resolveMaintenance(active, { schedule: essential }, now + 31 * 60_000, async () => now)).job, undefined);

  const owner = { ...external, GITHUB_ACTOR_ID: "175027490", GITHUB_ACTOR: "operator", GITHUB_TRIGGERING_ACTOR: "operator" };
  const manual = { inputs: { mode: "manual", job: "seed-curated-lists" } };
  assert.equal((await resolveMaintenance({ ...owner, CATALOGUE_CRON_ENABLED: "false" }, manual, now)).job, "seed-curated-lists");
  assert.equal((await resolveMaintenance({ ...owner, GITHUB_TRIGGERING_ACTOR: "test-bot" }, manual, now)).job, undefined);
  const scoped = { ...owner, CATALOGUE_SCOPED_PUBLICATION_HOLD: "true", CATALOGUE_BOUNDED_CURATION: "true" };
  const curated = { inputs: { ...manual.inputs, curated_list: "best-indie-under-20-hours" } };
  assert.equal((await resolveMaintenance(scoped, manual, now)).job, undefined);
  assert.equal((await resolveMaintenance(scoped, curated, now)).job, "seed-curated-lists");
  assert.equal((await resolveMaintenance({ ...scoped, GITHUB_RUN_ATTEMPT: "2" }, curated, now)).job, undefined);
  assert.equal((await resolveMaintenance(external, dispatch({ curated_list: "best-indie-under-20-hours" }), now)).job, undefined);
  const reviewed = { inputs: { ...curated.inputs, curated_entries: "fixture:123,other:456" } };
  assert.equal((await resolveMaintenance(scoped, reviewed, now)).job, "seed-curated-lists");
  assert.equal((await resolveMaintenance(scoped, { inputs: { ...reviewed.inputs, curated_entries: "fixture:0" } }, now)).job, undefined);
  const excerpts = { inputs: { mode: "manual", job: "refresh-steam-reviews", review_limit: "1" } };
  const steam = { ...scoped, CATALOGUE_BOUNDED_STEAM_REVIEWS: "true" };
  assert.equal((await resolveMaintenance(steam, excerpts, now)).job, "refresh-steam-reviews");
  assert.equal((await resolveMaintenance({ ...steam, GITHUB_RUN_ATTEMPT: "2" }, excerpts, now)).job, undefined);
  assert.equal((await resolveMaintenance(steam, { inputs: { ...excerpts.inputs, review_limit: "2" } }, now)).job, undefined);
});

test("Worker stays dormant and makes bounded dispatch attempts", async () => {
  const attempts = [];
  const waits = [];
  let noRetry = 0;
  const controller = { cron: workflowCron, scheduledTime: Date.parse(slot), noRetry: () => noRetry++ };
  const env = { ENABLE_EXTERNAL_CRON: "true", CATALOGUE_EXTERNAL_CRON_PLAN: handover, GITHUB_ACTIONS_DISPATCH_TOKEN: "fake" };
  const hooks = {
    now: () => now,
    wait: async ms => { waits.push(ms); },
    send: async (url, init) => {
      attempts.push({ url, body: JSON.parse(init.body) });
      return attempts.length === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": "2" } })
        : new Response(null, { status: 204 });
    },
  };
  await dispatchScheduled(controller, { ...env, ENABLE_EXTERNAL_CRON: "false" }, hooks);
  await dispatchScheduled({ ...controller, scheduledTime: Date.parse(slot) - 5 * 60_000 }, env, hooks);
  assert.equal(attempts.length, 0);
  await dispatchScheduled(controller, env, hooks);
  assert.deepEqual(waits, [2_000]);
  assert.equal(noRetry, 3);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].url, "https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/317757346/dispatches");
  assert.deepEqual(attempts[0].body, { ref: "main", inputs: { mode: "external_cron", scheduled_slot_utc: slot } });
  let failedAttempts = 0;
  await assert.rejects(dispatchScheduled(controller, env, {
    ...hooks, send: async () => { failedAttempts++; throw new Error("timeout"); },
  }), /outcome unknown/);
  assert.equal(failedAttempts, 1);
});


test("one prepared window gives baseline slots one owner and restores native ownership at the end", async () => {
  const from = "2026-11-29T00:00:00.000Z";
  const until = "2026-11-30T00:00:00.000Z";
  const before = Date.parse(from) - 40 * 60_000;
  const generated = preparePlan(from, until, before);
  const value = generated.github.CATALOGUE_EXTERNAL_CRON_PLAN;
  assert.equal(generated.cloudflare.vars.CATALOGUE_EXTERNAL_CRON_PLAN, value);
  assert.match(generated.planSha256, /^[a-f0-9]{64}$/);
  assert.equal(generated.cloudflare.workers_dev, false);
  assert.equal(generated.cloudflare.preview_urls, false);
  assert.deepEqual(generated.cloudflare.triggers.crons, [workflowCron]);
  assert.throws(() => preparePlan(from, until, Date.parse(from) - 29 * 60_000), /future/);
  assert.throws(() => preparePlan(from, undefined, before), /rollback/);
  assert.throws(() => preparePlan(from, from, before), /Invalid/);
  const planEnv = {
    CATALOGUE_EXTERNAL_CRON_PLAN: value,
    CATALOGUE_PLAYER_CRON_ENABLED: "true",
    CATALOGUE_UPCOMING_CRON_ENABLED: "true",
    CATALOGUE_FOLLOWUP_CRON_ENABLED: "true",
  };
  const plan = parsePlan(value);
  for (const schedule of handoffSchedules) {
    assert.equal(externalOwns(plan, schedule, Date.parse(from) - 1), false);
    assert.equal(externalOwns(plan, schedule, Date.parse(from)), true);
    assert.equal(externalOwns(plan, schedule, Date.parse(until)), false);
  }
  let dispatched = 0;
  let returnedToNative = 0;
  for (let time = Date.parse(from); time < Date.parse(until) + 86_400_000; time += 60_000) {
    const schedule = handoffSchedules.find(cron => matchesSlot(cron, time));
    if (!schedule) continue;
    const scheduled_slot_utc = new Date(time).toISOString();
    const checkTime = time + 60_000;
    const nativeResult = await resolveMaintenance({ ...native, ...planEnv },
      { schedule }, checkTime, async () => checkTime);
    const externalResult = await resolveMaintenance({ ...external, ...planEnv },
      dispatch({ scheduled_slot_utc }), checkTime);
    const expected = slots[schedule][0];
    assert.equal(Number(Boolean(nativeResult.job)) + Number(Boolean(externalResult.job)), 1);
    assert.equal(nativeResult.job || externalResult.job, expected);
    if (externalResult.job) dispatched++;
    if (nativeResult.job) returnedToNative++;
  }
  assert.equal(dispatched, 30);
  assert.equal(returnedToNative, 30);
  const optional = "23 6,18 * * *";
  const time = Date.parse("2026-11-29T06:23:00Z");
  assert.equal((await resolveMaintenance({ ...native, ...planEnv }, { schedule: optional }, time)).job, "refresh-trending");
  assert.equal((await resolveMaintenance({ ...external, ...planEnv },
    dispatch({ scheduled_slot_utc: new Date(time).toISOString() }), time)).job, undefined);
  assert.equal(isFreshSlot(slot, Date.parse(slot) + 30 * 60_000), true);
  assert.equal(isFreshSlot(slot, Date.parse(slot) + 30 * 60_000 + 1), false);
  assert.equal(isFreshSlot(slot, Date.parse(slot) - 1), false);
});

test("ownership resolution runs outside the serial database job", () => {
  const yaml = readFileSync(config, "utf8");
  const resolveJob = yaml.slice(yaml.indexOf("  resolve:"), yaml.indexOf("  run:"));
  const runJob = yaml.slice(yaml.indexOf("  run:"));
  assert.doesNotMatch(resolveJob, /concurrency:|secrets.SUPABASE_DB_URL|secrets.RAWG_API_KEY/);
  assert.match(runJob, /needs: resolve/);
  assert.match(runJob, /group: scheduled-maintenance\s+queue: max\s+cancel-in-progress: false/);
  assert.ok(runJob.indexOf("Check slot before database access") < runJob.indexOf("Check database pressure"));
  assert.ok(runJob.indexOf("Check database pressure") < runJob.indexOf("Claim automatic UTC slot"));
  assert.ok(runJob.indexOf("Claim automatic UTC slot") < runJob.indexOf("Check RAWG availability"));
  assert.match(runJob.slice(runJob.indexOf("Run maintenance job")), /AUTOMATIC_SLOT: \$\{\{ needs\.resolve\.outputs\.slot \}\}/);
});

test("a rejected dispatch is reported once and a success carries only safe receipt fields", async t => {
  const log = t.mock.method(console, "info", () => {});
  let sends = 0;
  const controller = { cron: workflowCron, scheduledTime: Date.parse(slot), noRetry() {} };
  const env = { ENABLE_EXTERNAL_CRON: "true", CATALOGUE_EXTERNAL_CRON_PLAN: handover, GITHUB_ACTIONS_DISPATCH_TOKEN: "never-log" };
  const body = JSON.stringify({ workflow_run_id: 123, html_url: "ignored" });
  await dispatchScheduled(controller, env, {
    now: () => now,
    send: async () => new Response(body, { status: 200, headers: { "Content-Length": String(body.length) } }),
  });
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]), { outcome: "dispatch-accepted", slot, status: 200, runId: 123 });
  await assert.rejects(dispatchScheduled(controller, env, {
    now: () => now,
    send: async () => { sends++; return new Response("never-log", { status: 403 }); },
  }), /GitHub dispatch HTTP 403 at 2026-11-25T06:47/);
  assert.equal(sends, 1);
  await assert.rejects(dispatchScheduled(controller, env, {
    now: () => now,
    send: async (_url, options) => {
      sends++;
      assert.equal(options.redirect, "manual");
      return Response.redirect("https://example.invalid");
    },
  }), /GitHub dispatch HTTP 302 at 2026-11-25T06:47/);
  assert.equal(sends, 2);
  assert.equal(log.mock.callCount(), 1);
});

test("hosted trigger seconds map only to the current nominal UTC minute", async () => {
  const time = Date.parse(slot);
  const env = { ENABLE_EXTERNAL_CRON: "true", CATALOGUE_EXTERNAL_CRON_PLAN: handover,
    GITHUB_ACTIONS_DISPATCH_TOKEN: "fixture" };
  const received = [];
  const send = async (_url, options) => {
    received.push(JSON.parse(options.body).inputs.scheduled_slot_utc);
    return new Response(null, { status: 204 });
  };
  const attempt = (scheduledTime, wallTime) => dispatchScheduled({ cron: workflowCron, scheduledTime, noRetry() {} }, env,
    { now: () => wallTime, send });
  await attempt(time + 52_468, time + 53_000);
  await attempt(time + 60_000, time + 66_000);
  await attempt(time + 52_468, time + 301_000);
  await attempt(time + 52_468, time + 50_000);
  assert.deepEqual(received, [slot]);
});

test("audits exact durable claims across the ownership boundaries without dispatching or writing", async () => {
  const encodedPlan = JSON.stringify({
    from: "2026-11-25T07:13:00.000Z", until: "2026-11-25T09:13:00.000Z", schedules: [player],
  });
  const flags = { CATALOGUE_CRON_ENABLED: "true", CATALOGUE_PLAYER_CRON_ENABLED: "true" };
  const from = "2026-11-25T06:00:00.000Z";
  const until = "2026-11-25T09:15:00.000Z";
  const now = Date.parse(until);
  const expected = expectedClaims({ encodedPlan, flags, from, until, now });
  assert.deepEqual(expected.map(({ slot, expectedOwner }) => [slot.slice(11, 16), expectedOwner]), [
    ["06:13", "github"], ["07:13", "cloudflare"], ["08:13", "cloudflare"], ["09:13", "github"],
  ]);
  const calls = [];
  const report = await readClaimAudit({
    begin(mode, read) {
      assert.equal(mode, "read only");
      return read((parts, ...args) => {
        calls.push(parts.join("?"));
        if (!args.length) return [];
        assert.deepEqual(args[0], expected.map(row => row.id));
        return [
          { id: expected[0].id, job_name: "automatic-cron-slot", status: "success", claimed_job: expected[0].job,
            nominal_slot: expected[0].slot, started_at: "2026-11-25T06:14:00.000Z" },
          { id: expected[2].id, job_name: "automatic-cron-slot", status: "success", claimed_job: "wrong",
            nominal_slot: expected[2].slot },
        ];
      });
    },
  }, expected);
  assert.deepEqual(report.map(row => row.state), ["claimed", "missing-claim", "conflicting-claim", "lease-open"]);
  assert.match(calls.at(-1), /FROM public.scheduler_runs WHERE id = ANY/);
  assert.deepEqual(expectedClaims({ encodedPlan, flags: { ...flags, CATALOGUE_PLAYER_CRON_ENABLED: "false" },
    from, until, now }), []);
  assert.throws(() => expectedClaims({ encodedPlan, flags: { CATALOGUE_CRON_ENABLED: "true" }, from, until, now }),
    /CATALOGUE_PLAYER_CRON_ENABLED/);
  assert.throws(() => expectedClaims({ encodedPlan: handover, flags, from, until, now }), /finite/);
});

test("independent health expects every essential slot once, regardless of its owner", async () => {
  const { essentialClaims, reconcileClaims } = await import("./audit-slots.mjs");
  const flags = { CATALOGUE_CRON_ENABLED: "true", CATALOGUE_FOLLOWUP_CRON_ENABLED: "true",
    CATALOGUE_PLAYER_CRON_ENABLED: "true", CATALOGUE_UPCOMING_CRON_ENABLED: "true" };
  // A check that GitHub starts five hours late still covers yesterday's 20:53.
  const late = Date.parse("2026-12-25T20:58:00.000Z");
  const expected = essentialClaims(flags, late);
  assert.equal(new Set(expected.map(row => row.id)).size, expected.length);
  assert.ok(expected.every(row => row.expired));
  const of = job => expected.filter(row => row.job === job).map(row => row.slot.slice(8, 16));
  assert.deepEqual(of("re-enrich"), ["25T06:47", "25T13:47"]);
  assert.deepEqual(of("refresh-upcoming-snapshot"), ["24T20:53", "25T02:53", "25T08:53", "25T14:53"]);
  assert.ok(reconcileClaims(expected, []).every(row => row.state === "missing-claim"));
  assert.throws(() => essentialClaims({ ...flags, CATALOGUE_CRON_ENABLED: "false" }, late), /enabled cron flags/);
  assert.equal(essentialClaims({ ...flags, CATALOGUE_PLAYER_CRON_ENABLED: "false" }, late)
    .some(row => row.job === "refresh-player-counts"), false);
});
