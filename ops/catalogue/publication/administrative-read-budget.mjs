import { randomBytes } from 'node:crypto';

const maxSampleMs = 120_000;
const dayMs = 86_400_000;
export const adminReadDailyCap = 1_600_000;
export const accountReadStop = 3_000_000;
export const steamActivationReadLimit = 1_250_000;
export const steamServingPreflightReadLimit = 260_000;
const maxDailyLeases = 96;
const leaseAccountingReads = 2 * maxDailyLeases + 2;

export class D1ReadBudgetError extends Error {
  constructor(message = 'Protected D1 read budget unavailable', reason = 'admission-unavailable') {
    super(message);
    this.name = 'D1ReadBudgetError';
    this.reason = reason;
  }
}

const validRows = value => Number.isSafeInteger(value) && value >= 0;

/** Reserve one run before its first D1 request. Both accounted reads and
 * outstanding holds count against the account watermark to cover analytics lag.
 * The existing write-hold table is keyed separately for reads.
 */
export async function openAdministrativeReadBudget({ control, readUsage, limit, minimum = limit, clock = Date.now }) {
  if (!validRows(limit) || limit < 1 || limit > adminReadDailyCap) throw new RangeError('Invalid D1 administrative read limit');
  if (!validRows(minimum) || minimum < 1 || minimum > limit) throw new RangeError('Invalid minimum D1 administrative read limit');
  let usage;
  try {
    usage = await readUsage();
  } catch {
    throw new D1ReadBudgetError('Fresh account read capacity is unavailable');
  }
  const now = clock();
  const utcDay = new Date(now).toISOString().slice(0, 10);
  const deadline = Date.parse(utcDay + 'T00:00:00.000Z') + dayMs - maxSampleMs;
  const measured = Date.parse(usage?.observedAt);
  if (usage?.scope !== 'account' || usage.plan !== 'free' || usage.utcDay !== utcDay ||
      !(measured <= now && measured >= now - maxSampleMs) || now >= deadline ||
      !validRows(usage.rowsRead) || usage.rowsRead + minimum + leaseAccountingReads >= accountReadStop) throw new D1ReadBudgetError();

  const bucket = 'reads:' + utcDay;
  const id = randomBytes(32).toString('hex');
  const maximumHold = limit + leaseAccountingReads;
  const minimumHold = minimum + leaseAccountingReads;
  const accountHeadroom = accountReadStop - usage.rowsRead;
  const row = await control.prepare(`INSERT INTO publication_write_hold(utc_day,batch_sha256,held_rows)
    SELECT ?,?,approved FROM (
      SELECT MIN(?, ?-previous, ?-previous) AS approved,leases FROM (
        SELECT coalesce(sum(held_rows),0) AS previous,count(*) AS leases
        FROM (SELECT held_rows FROM publication_write_hold WHERE utc_day=? LIMIT ${maxDailyLeases})
      )
    )
    WHERE leases < ? AND approved >= ?
    RETURNING held_rows`, maxDailyLeases + 8).bind(bucket, id, maximumHold, adminReadDailyCap, accountHeadroom,
      bucket, maxDailyLeases, minimumHold).first();
  const held = row?.held_rows;
  if (row === null) throw new D1ReadBudgetError('Protected D1 reservation unavailable', 'reservation-unavailable');
  if (!validRows(held) || held < minimumHold || held > maximumHold) throw new D1ReadBudgetError();
  const allowance = held - leaseAccountingReads;

  let reserved = 0;
  let used = 0;
  let inFlight = 0;
  let uncertain = false;
  let closed = false;
  let settlement;
  return {
    allowance,
    usage: () => ({ allowance, reads: used, accountingReads: leaseAccountingReads, uncertain: uncertain || inFlight > 0 }),
    remaining() {
      return closed || uncertain || clock() >= deadline ? 0 : allowance - used - reserved;
    },
    book(rows) {
      if (closed || uncertain || clock() >= deadline || !validRows(rows) || used + reserved + rows > allowance) {
        throw new D1ReadBudgetError();
      }
      reserved += rows;
      inFlight++;
      return (actual) => {
        reserved -= rows;
        inFlight--;
        if (!validRows(actual) || actual > rows) {
          uncertain = true;
          throw new D1ReadBudgetError('D1 statement exceeded its reviewed read envelope or returned incomplete metering', 'uncertain-metering');
        }
        used += actual;
      };
    },
    close() {
      if (closed) return settlement;
      closed = true;
      settlement = (async () => {
        if (uncertain || inFlight || clock() >= deadline) return;
        const charged = used + leaseAccountingReads;
        if (charged === held) return;
        await control.prepare(`UPDATE publication_write_hold SET held_rows=?
          WHERE utc_day=? AND batch_sha256=? AND held_rows=?`, 8).bind(charged, bucket, id, held).all();
      })();
      return settlement;
    },
  };
}
