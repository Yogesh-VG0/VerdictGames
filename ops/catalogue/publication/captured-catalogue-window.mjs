import assert from 'node:assert/strict';
import { referenceTables } from './reconcile-current-data.mjs';

const watched = new Set(['games', 'lists', 'profiles', ...referenceTables]);
const operations = new Set(['INSERT', 'UPDATE', 'DELETE']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function revision(value) {
  assert.ok(typeof value === 'string' && /^\d{1,19}$/.test(value), 'Invalid catalogue revision');
  return BigInt(value);
}

export function createCapturedCatalogueReader(sql) {
  return {
    async readHead() {
      const [row] = await sql`SELECT catalogue_source.read_publication_head()::text AS revision`;
      return row?.revision;
    },
    async readPage(after, through, limit) {
      return sql`SELECT revision::text, dataset, entity_id, previous_entity_id, previous_slug,
        canonical_slug, operation, requires_withdrawal_check
        FROM catalogue_source.read_changes(${after}::bigint, ${through}::bigint, ${limit}) AS change ORDER BY change.revision`;
    },
  };
}

/** Read a fenced source window for staging. The live publisher must separately verify its withdrawals. */
export async function collectCapturedCatalogueWindow(reader, { after, through }) {
  let cursor = revision(after);
  const target = revision(through);
  assert.ok(target >= cursor && target - cursor <= 2000n, 'Invalid bounded catalogue window');
  assert.equal(await reader.readHead(), through, 'Source watermark differs from the requested fence');
  const touched = new Map();
  const withdrawalChecks = [];
  while (cursor < target) {
    const page = await reader.readPage(cursor.toString(), through, 100);
    assert.ok(Array.isArray(page) && page.length > 0 && page.length <= 100, 'Missing or oversized catalogue change page');
    for (const change of page) {
      const next = revision(change.revision);
      assert.ok(next === cursor + 1n && next <= target && watched.has(change.dataset)
        && uuid.test(change.entity_id) && (change.previous_entity_id == null || uuid.test(change.previous_entity_id))
        && operations.has(change.operation) && typeof change.requires_withdrawal_check === 'boolean',
      'Invalid or missing catalogue change revision');
      if (!touched.has(change.dataset)) touched.set(change.dataset, new Set());
      touched.get(change.dataset).add(change.entity_id);
      if (change.previous_entity_id) touched.get(change.dataset).add(change.previous_entity_id);
      if (change.requires_withdrawal_check) withdrawalChecks.push(change);
      cursor = next;
    }
  }
  assert.equal(await reader.readHead(), through, 'Source watermark changed during capture');
  return { after, through, touched: Object.fromEntries([...touched].map(([table, ids]) => [table, [...ids].sort()])),
    withdrawalChecks };
}
