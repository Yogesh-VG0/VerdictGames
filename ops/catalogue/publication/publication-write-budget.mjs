const maxAgeMs = 120_000;
const sha256 = /^[a-f0-9]{64}$/;
// Keep the last 5,000 Free rows for production recovery and unrelated account
// writes. A durable hold counts against the account reading until the day resets.
export const publicationDailyWriteCap = 95_000;
const dayHoldProbeLimit = 4097;
export const publicationWriteHoldReadLimit = dayHoldProbeLimit + 63;
export const publicationWriteSettlementReadLimit = 8;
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

function writeWindow(usage, now) {
  const utcDay = new Date(now).toISOString().slice(0, 10);
  const midnight = Date.parse(utcDay + "T00:00:00.000Z") + 86_400_000;
  const measured = Date.parse(usage?.observedAt);
  if (usage?.scope !== "account" || usage?.plan !== "free" || usage?.utcDay !== utcDay || !Number.isFinite(measured) ||
      new Date(measured).toISOString().slice(0, 10) !== utcDay || measured > now || now - measured >= maxAgeMs ||
      now >= midnight - maxAgeMs || !Number.isSafeInteger(usage?.rowsWritten) || usage.rowsWritten < 0) return null;
  return { utcDay, midnight };
}

// A negative preflight can skip expensive reads. Only an atomic hold permits writes.
export async function servingWriteHeadroom(db, usage, protectedWrites, now = Date.now()) {
  if (!Number.isSafeInteger(protectedWrites) || protectedWrites < 0 || protectedWrites >= publicationDailyWriteCap ||
      !writeWindow(usage, now)) return null;
  const row = await db.prepare(publicationHeldRows, publicationWriteHoldReadLimit).bind(usage.utcDay).first();
  if (!Number.isSafeInteger(row?.n) || row.n < 0) return null;
  const balance = publicationDailyWriteCap - protectedWrites - usage.rowsWritten - row.n;
  return { utcDay: usage.utcDay, observedAt: usage.observedAt, cap: publicationDailyWriteCap,
    accountWrites: usage.rowsWritten, heldRows: row.n, protectedWrites, balance, available: Math.max(0, balance) };
}

export function createPublicationWriteBudget(db, readAccountUsage, { protectedWrites = 0, settleMeasured = false, clock = Date.now } = {}) {
  if (!Number.isSafeInteger(protectedWrites) || protectedWrites < 0 || protectedWrites >= publicationDailyWriteCap) {
    throw new RangeError("Invalid protected catalogue write reserve");
  }
  return async ({ batchSha256, writes }) => {
    if (!sha256.test(batchSha256 ?? "") || !Number.isSafeInteger(writes) || writes <= 0 || writes >= publicationDailyWriteCap) {
      throw new RangeError("Invalid catalogue batch write hold");
    }
    const usage = await readAccountUsage();
    const now = clock();
    const window = writeWindow(usage, now);
    if (!window) return null;
    const { utcDay, midnight } = window;

    // The budget table uses its primary B-tree and no secondary write indexes.
    const held = writes + 1;
    const row = await db.prepare(reserve, publicationWriteHoldReadLimit).bind(utcDay, batchSha256, held, usage.rowsWritten, protectedWrites,
      held, utcDay, publicationDailyWriteCap).first();
    if (row?.held_rows !== held) return null;
    const permit = { utcDay, rows: writes, batchSha256, deadline: midnight - maxAgeMs };
    if (!settleMeasured) return permit;
    let settlement;
    return { ...permit, settle(actual) {
      if (settlement) return settlement;
      settlement = (async () => {
        // The initial insert and the settlement write both remain charged.
        // The unused reservation must already cover this additional write.
        if (!Number.isSafeInteger(actual) || actual < 1 || actual >= writes - 1 || clock() >= permit.deadline) return 0;
        const charged = actual + 2;
        const updated = await db.prepare(`UPDATE publication_write_hold SET held_rows=?
          WHERE utc_day=? AND batch_sha256=? AND held_rows=? RETURNING held_rows`,
        publicationWriteSettlementReadLimit).bind(charged, utcDay, batchSha256, held).first();
        return updated?.held_rows === charged ? held - charged : 0;
      })();
      return settlement;
    } };

  };
}
