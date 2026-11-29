import assert from "node:assert/strict";

const xid = value => typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function createDirtyCatalogueReader(sql) {
  return {
    async settledBefore() {
      const [row] = await sql`SELECT catalogue_dirty.settled_before()::text AS xid`;
      return row.xid;
    },
    async read(start, before, after, gameAfter, limit) {
      return sql`SELECT writer_xid::text AS xid, game_id AS id
        FROM catalogue_dirty.read_keys(${start}::xid8, ${before}::xid8,
          ${after}::xid8, ${gameAfter}::uuid, ${limit}::integer) AS keys
        ORDER BY keys.writer_xid, keys.game_id`;
    },
  };
}

/** Staging only. The cursor advances after durable staging of this page.
 * A consumer acknowledgement requires separate publication certification.
 */
export async function readDirtyCataloguePage(reader, { start, before, cursor = null, limit = 100 }) {
  assert.ok(xid(start) && xid(before) && BigInt(start) < BigInt(before) &&
    Number.isInteger(limit) && limit >= 1 && limit <= 100, "Invalid dirty catalogue window");
  if (cursor) {
    assert.ok(xid(cursor.xid) && uuid.test(cursor.id) &&
      BigInt(cursor.xid) >= BigInt(start) && BigInt(cursor.xid) < BigInt(before), "Invalid dirty catalogue cursor");
  }
  const page = await reader.read(start, before, cursor?.xid ?? null, cursor?.id ?? null, limit);
  assert.ok(Array.isArray(page) && page.length <= limit, "Invalid dirty catalogue page");
  let prior = cursor;
  for (const row of page) {
    assert.ok(xid(row.xid) && uuid.test(row.id) && BigInt(row.xid) >= BigInt(start) && BigInt(row.xid) < BigInt(before) &&
      (!prior || BigInt(prior.xid) < BigInt(row.xid) || (prior.xid === row.xid && prior.id < row.id)),
    "Invalid ordering or dirty key outside settled window");
    prior = row;
  }
  return { gameIds: [...new Set(page.map(row => row.id))], cursor: prior, complete: page.length < limit };
}
