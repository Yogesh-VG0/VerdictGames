import { fileURLToPath } from "node:url";
import { connectDb, closeDb } from "../../scripts/lib/db-connect.mjs";
import { slotId } from "./claim.mjs";
import { externalOwns, hourlyPlayersCron, matchesSlot, maxSlotAgeMs, parsePlan, parseUtcMinute, slots } from "./slots.mjs";

export function expectedClaims({ encodedPlan, flags, from, until, now = Date.now() }) {
  const plan = parsePlan(encodedPlan);
  const start = parseUtcMinute(from);
  const end = parseUtcMinute(until);
  if (!Number.isFinite(plan?.end) || !(end > start && end <= now && end - start <= 48 * 3_600_000)) {
    throw new Error("Use a finite configured ownership plan and at most 48 elapsed UTC hours");
  }
  if (flags.CATALOGUE_CRON_ENABLED !== "true") throw new Error("Verify the enabled cron flags for this interval");
  const schedules = plan.schedules.filter(schedule => {
    const gate = slots[schedule][1];
    if (!gate) return true;
    if (!["true", "false"].includes(flags[gate])) throw new Error("Verify " + gate + " for the audit interval");
    return flags[gate] === "true";
  });
  const rows = [];
  for (let time = start; time < end; time += 60_000) {
    for (const schedule of schedules) {
      if (!matchesSlot(schedule, time)) continue;
      const job = slots[schedule][0];
      const slot = new Date(time).toISOString();
      rows.push({ job, slot, id: slotId(job, slot), expectedOwner: externalOwns(plan, schedule, time) ? "cloudflare" : "github",
        expired: now - time > maxSlotAgeMs });
    }
  }
  if (rows.length > 128) throw new Error("Shorten the claim audit interval");
  return rows;
}

// Slots the catalogue depends on, whichever scheduler owns them. Independent
// health uses this without reading the ownership plan it is checking.
export function essentialClaims(flags, now = Date.now()) {
  const minute = value => new Date(Math.floor(value / 60_000) * 60_000).toISOString();
  const from = minute(now - 30 * 3_600_000), until = minute(now - 90 * 60_000);
  const schedules = [hourlyPlayersCron, "17 0,12 * * *", "53 2,8,14,20 * * *", "47 6 * * *", "47 13 * * *"];
  return expectedClaims({ encodedPlan: JSON.stringify({ from, until, schedules }), flags, from, until, now });
}

export function reconcileClaims(expected, receipts) {
  const byId = new Map(receipts.map(receipt => [receipt.id, receipt]));
  return expected.map(({ id, job, slot, expectedOwner, expired }) => {
    const receipt = byId.get(id);
    if (!receipt) return { job, slot, expectedOwner, state: expired ? "missing-claim" : "lease-open" };
    if (receipt.job_name !== "automatic-cron-slot" || receipt.status !== "success" ||
        receipt.claimed_job !== job || receipt.nominal_slot !== slot) {
      return { job, slot, expectedOwner, state: "conflicting-claim" };
    }
    return { job, slot, expectedOwner, state: "claimed", claimedAt: receipt.started_at };
  });
}

export async function readClaimAudit(sql, expected) {
  if (!expected.length) return [];
  const ids = expected.map(slot => slot.id);
  const receipts = await sql.begin("read only", async tx => {
    await tx`SET LOCAL statement_timeout = '1200ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    return tx`SELECT id, job_name, status, started_at, metadata->>'job' AS claimed_job,
      metadata->>'nominal_slot' AS nominal_slot FROM public.scheduler_runs WHERE id = ANY(${ids}::uuid[])`;
  });
  return reconcileClaims(expected, receipts);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from, until] = process.argv.slice(2);
  const expected = expectedClaims({ from, until, encodedPlan: process.env.CATALOGUE_EXTERNAL_CRON_PLAN, flags: process.env });
  if (expected.length === 0) {
    console.log("[]");
  } else {
    const sql = connectDb("maintenance-slot-audit");
    try {
      const report = await readClaimAudit(sql, expected);
      console.log(JSON.stringify(report, null, 2));
      if (report.some(row => row.state === "missing-claim" || row.state === "conflicting-claim")) process.exitCode = 1;
    } finally {
      await closeDb(sql, "maintenance-slot-audit");
    }
  }
}
