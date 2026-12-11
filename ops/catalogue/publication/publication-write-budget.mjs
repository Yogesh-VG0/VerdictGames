const maxAgeMs = 120_000;
const sha256 = /^[a-f0-9]{64}$/;
// Keep the last 5,000 Free rows for production recovery and unrelated account
// writes. A durable hold counts against the account reading until the day resets.
export const publicationDailyWriteCap = 95_000;
const dayHoldProbeLimit = 4097;
export const publicationWriteHoldReadLimit = dayHoldProbeLimit + 63;
const dayHoldSlice = `SELECT held_rows FROM publication_write_hold WHERE utc_day=? LIMIT ${dayHoldProbeLimit}`;
export const publicationHeldRows = `SELECT COALESCE(SUM(held_rows),0) AS n FROM (${dayHoldSlice})
  HAVING COUNT(*) < ${dayHoldProbeLimit}`;

export const publicationWriteBudgetSchema = `CREATE TABLE IF NOT EXISTS publication_write_hold (
  utc_day TEXT NOT NULL, batch_sha256 TEXT NOT NULL,
  held_rows INTEGER NOT NULL CHECK (held_rows > 1),
  PRIMARY KEY (utc_day, batch_sha256)
) WITHOUT ROWID`;

// Day-specific holds are intentionally charged in addition to reported usage.
// This leaves a conservative margin when provider metering arrives late. A
// duplicate hold must reconcile the original batch rather than issuing it again.
const reserve = `INSERT INTO publication_write_hold (utc_day,batch_sha256,held_rows)
  SELECT ?,?,? WHERE ? + ? + ? + (
    ${publicationHeldRows}
  ) <= ?
  ON CONFLICT(utc_day,batch_sha256) DO NOTHING
  RETURNING held_rows`;

export function createPublicationWriteBudget(db, readAccountUsage, { protectedWrites = 0, clock = Date.now } = {}) {
  if (!Number.isSafeInteger(protectedWrites) || protectedWrites < 0 || protectedWrites >= publicationDailyWriteCap) {
    throw new RangeError("Invalid protected catalogue write reserve");
  }
  return async ({ batchSha256, writes }) => {
    if (!sha256.test(batchSha256 ?? "") || !Number.isSafeInteger(writes) || writes <= 0 || writes >= publicationDailyWriteCap) {
      throw new RangeError("Invalid catalogue batch write hold");
    }
    const usage = await readAccountUsage();
    const now = clock();
    const utcDay = new Date(now).toISOString().slice(0, 10);
    const midnight = Date.parse(utcDay + "T00:00:00.000Z") + 86_400_000;
    const measured = Date.parse(usage?.observedAt);
    if (usage?.scope !== "account" || usage?.plan !== "free" || usage?.utcDay !== utcDay || !Number.isFinite(measured) ||
        new Date(measured).toISOString().slice(0, 10) !== utcDay || measured > now || now - measured >= maxAgeMs ||
        now >= midnight - maxAgeMs || !Number.isSafeInteger(usage?.rowsWritten) || usage.rowsWritten < 0) return null;

    // The budget table uses its primary B-tree and no secondary write indexes.
    const held = writes + 1;
    const row = await db.prepare(reserve, publicationWriteHoldReadLimit).bind(utcDay, batchSha256, held, usage.rowsWritten, protectedWrites,
      held, utcDay, publicationDailyWriteCap).first();
    return row?.held_rows === held ? { utcDay, rows: writes, batchSha256, deadline: midnight - maxAgeMs } : null;
  };
}
