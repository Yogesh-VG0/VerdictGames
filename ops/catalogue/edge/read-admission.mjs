// Staged R4 envelope only. These provisional per-request holds must be
// replaced by measured hosted bounds before opening public traffic.
export const readLanes = Object.freeze({
  relevance: { rows: 300_000, requests: 1_000, hold: 1_000 },
  // Exact lookups check at most two identities against the visibility ledger.
  // Keep the daily row budget and meter every read against the smaller hold.
  projection: { rows: 36_000, requests: 1_125, hold: 32 },
  trending: { rows: 400_000, requests: 1_000, hold: 42_000 },
  ranked: { rows: 650_000, requests: 1_000, hold: 42_000 },
});
const utcDayMs = 86_400_000;
const boundaryMs = 120_000;
const candidatePermits = 8;
const dailyAcceptanceCandidates = 6;
const acceptancePermits = candidatePermits * dailyAcceptanceCandidates;
const acceptanceWindowMs = 300_000;
const digest = /^[a-f0-9]{64}$/;
export const admissionSchema = `CREATE TABLE IF NOT EXISTS admission (
  slot INTEGER PRIMARY KEY CHECK(slot=1), lane TEXT NOT NULL, day INTEGER NOT NULL,
  held INTEGER NOT NULL, permits INTEGER NOT NULL, closed INTEGER NOT NULL
)`;
export const acceptanceAdmissionSchema = `CREATE TABLE IF NOT EXISTS projection_acceptance (
  candidate TEXT PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL, scope TEXT NOT NULL
) WITHOUT ROWID`;

export function readWindow(now) {
  const start = Math.floor(now / utcDayMs) * utcDayMs;
  const until = start + utcDayMs;
  return now < until - boundaryMs ? { start, deadline: until - boundaryMs } : null;
}

export function catalogueLane(state, generation) {
  const filtered = state.query || state.platform !== "All" || state.genre || state.year || state.monetization !== "All";
  if ((!filtered && generation) || state.sort === "relevance" && state.query) return "relevance";
  return state.sort === "trending" ? "trending" : "ranked";
}

export function reserveLane(sql, lane, expectedStart, clock = Date.now()) {
  if (!Object.hasOwn(readLanes, lane)) return { ok: false };
  const now = readWindow(clock);
  if (!now || now.start !== expectedStart) return { ok: false };
  const limit = readLanes[lane];
  const heldForAcceptance = lane === 'projection' ? remainingAcceptancePermits(sql,now.start)*limit.hold : 0;
  // One atomic statement admits, rolls the same lane forward, or denies.
  // Permits are never refunded. A lost response cannot grant unheld work.
  const rows = sql.exec(`INSERT INTO admission VALUES (1, ?, ?, ?, 1, 0)
    ON CONFLICT(slot) DO UPDATE SET
      day=excluded.day,
      held=CASE WHEN excluded.day>admission.day THEN excluded.held ELSE admission.held+excluded.held END,
      permits=CASE WHEN excluded.day>admission.day THEN 1 ELSE admission.permits+1 END,
      closed=0
    WHERE excluded.lane=admission.lane AND
      (excluded.day>admission.day OR (excluded.day=admission.day AND admission.closed=0
        AND admission.held+excluded.held<=? AND admission.permits<?))
    RETURNING day,held,permits`, lane, now.start, limit.hold, limit.rows - heldForAcceptance,
  limit.requests - heldForAcceptance / limit.hold).toArray();
  return rows.length ? { ok: true, start: rows[0].day, hold: limit.hold } : { ok: false };
}

export function canBookProjectionAcceptance(sql, start, clock = Date.now()) {
  const window = readWindow(clock);
  if (!window || window.start !== start || clock + acceptanceWindowMs >= window.deadline) return false;
  const count = sql.exec('SELECT count(*) AS count FROM projection_acceptance WHERE day=?', start).toArray()[0].count;
  if (count >= dailyAcceptanceCandidates) return false;
  const current = sql.exec('SELECT lane,day,held,permits,closed FROM admission WHERE slot=1').toArray()[0];
  const { hold, rows, requests } = readLanes.projection;
  return !current || current.lane === 'projection' && (current.day < start ||
    current.day === start && current.closed === 0 && current.held + candidatePermits * hold <= rows &&
    current.permits + candidatePermits <= requests);
}

// Called in a synchronous storage transaction on the existing projection object.
export function reserveProjectionAcceptance(sql, candidate, scope, start, clock = Date.now(), minimum = 3) {
  const window = readWindow(clock);
  if (!digest.test(candidate ?? '') || !digest.test(scope ?? '') || !Number.isSafeInteger(start) ||
      window?.start !== start || clock + acceptanceWindowMs >= window.deadline || (minimum !== 2 && minimum !== 3)) return false;
  const { rows, requests, hold } = readLanes.projection;
  const existing = sql.exec('SELECT scope,used FROM projection_acceptance WHERE candidate=? AND day=?', candidate, start).toArray()[0];
  if (existing) {
    return existing.scope === scope && existing.used <= candidatePermits - minimum &&
      sql.exec("SELECT 1 FROM admission WHERE day=? AND lane='projection' AND closed=0", start).toArray().length === 1;
  }
  const count = sql.exec('SELECT count(*) AS count FROM projection_acceptance WHERE day=?', start).toArray()[0].count;
  if (count >= dailyAcceptanceCandidates) {
    const current = sql.exec('SELECT lane,day,closed FROM admission WHERE slot=1').toArray()[0];
    return current?.lane === 'projection' && current.day === start && current.closed === 0 ? 'daily-limit' : false;
  }
  const booked = sql.exec(`INSERT INTO admission VALUES (1,'projection',?,?,?,0)
    ON CONFLICT(slot) DO UPDATE SET day=excluded.day,closed=0,
      held=CASE WHEN excluded.day>admission.day THEN excluded.held ELSE admission.held+excluded.held END,
      permits=CASE WHEN excluded.day>admission.day THEN excluded.permits ELSE admission.permits+excluded.permits END
    WHERE admission.lane='projection' AND (excluded.day>admission.day OR
      (excluded.day=admission.day AND admission.closed=0 AND admission.held+excluded.held<=? AND admission.permits+excluded.permits<=?))
    RETURNING slot`, start, candidatePermits * hold, candidatePermits, rows, requests).toArray();
  if (!booked.length) return false;
  sql.exec('DELETE FROM projection_acceptance WHERE day<?', start).toArray();
  sql.exec('INSERT INTO projection_acceptance VALUES (?,?,0,?)', candidate, start, scope).toArray();
  return true;
}

export function spendProjectionAcceptance(sql, candidate, scope, start, clock = Date.now()) {
  if (!digest.test(candidate ?? '') || !digest.test(scope ?? '') || !Number.isSafeInteger(start) ||
      readWindow(clock)?.start !== start) return { ok: false };
  const spent = sql.exec(`UPDATE projection_acceptance SET used=used+1 WHERE candidate=? AND scope=? AND day=? AND used<?
    AND EXISTS(SELECT 1 FROM admission WHERE day=? AND lane='projection' AND closed=0)
    RETURNING used`, candidate, scope, start, candidatePermits, start).toArray();
  return spent.length ? { ok: true, start, hold: readLanes.projection.hold } : { ok: false };
}

export async function reserveCatalogueRead(namespace, lane, now = Date.now()) {
  const window = readWindow(now);
  if (!window) return { ok: false };
  // Every instance must use the same namespace and stable lane names. Object
  // names deliberately exclude candidate generations and request input.
  const stub = namespace.getByName("catalogue-r4-" + lane);
  const grant = await stub.reserve(lane, window.start);
  const hold = readLanes[lane].hold;
  // The projection reader and admission object deploy separately. The old
  // object may reserve 120 rows during the rollout. The reader still uses 32.
  const compatibleHold = grant?.hold === hold || (lane === 'projection' && grant?.hold === 120);
  if (grant?.ok !== true || grant.start !== window.start || !compatibleHold ||
      Date.now() >= window.deadline) return { ok: false };
  return { ok: true, deadline: window.deadline, hold, stub, start: window.start };
}

export async function requestProjectionAcceptance(namespace, operation, candidate, scope, minimum, now = Date.now()) {
  const window = readWindow(now);
  if (!window) return null;
  const stub = namespace.getByName('catalogue-r4-projection');
  if (operation === 'reserve') return await stub.reserveAcceptance(candidate, scope, window.start, minimum);
  const grant = await stub.spendAcceptance(candidate, scope, window.start);
  if (grant?.ok !== true || grant.start !== window.start || grant.hold !== readLanes.projection.hold ||
      Date.now() >= window.deadline) return null;
  return { hold: grant.hold, start: grant.start, deadline: window.deadline, stub };
}

export function admittedCatalogue(db, grant, meter = { rows: 0 }) {
  return { prepare(sql) {
    return { bind(...args) {
      async function all() {
        if (Date.now() >= grant.deadline || meter.rows >= grant.hold) throw new Error("Catalogue read hold closed");
        const result = await db.prepare(sql).bind(...args).all();
        const rows = result.meta?.rows_read;
        if (!Number.isSafeInteger(rows) || rows < 0 || meter.rows + rows > grant.hold) {
          await grant.stub.close(grant.start);
          throw new Error("Catalogue read metering exceeded its hold or was unavailable");
        }
        meter.rows += rows;
        return result;
      }
      return { all, async first() {
        const result = await all();
        return result.success ? result.results[0] ?? null : null;
      } };
    } };
  } };
}

// Only for confirmShell, which charges its own dual-day authority after
// normal reservations close. Ordinary leases and acceptance are unchanged.
export function shellWindow(now) {
  if (!Number.isSafeInteger(now) || now<0) return null;
  const ordinary=readWindow(now);
  if(ordinary) return ordinary;
  const start=Math.floor(now/utcDayMs)*utcDayMs;
  return {start,deadline:start+utcDayMs,midnight:true};
}

export function remainingAcceptancePermits(sql,start) {
  return Math.max(0, acceptancePermits - candidatePermits * sql.exec(
    'SELECT count(*) AS count FROM projection_acceptance WHERE day=?', start).toArray()[0].count);
}
