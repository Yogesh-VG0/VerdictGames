// Node 24 offline qualification. Caller supplies the complete independently
// admitted inventory for this generation. No network or live fallback here.
import { GAME_DETAIL_COLUMNS, needsLivePurchaserPath } from '../../src/lib/services/document-contract.ts';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../../src/lib/utils/game-slug-redirects.mjs';
import { packDocuments } from './document-pack.mjs';

export function packPublicGameDocuments({ records, inventory, revision }) {
  if (revision !== visibilityExclusions) throw Error('Unrecognized exclusion set');
  const live = new Set();
  const ids = new Set();
  const expected = new Map(inventory.map(({slug,id}) => [slug,id]));
  if (expected.size !== records.length || inventory.length !== records.length) {
    throw Error('Inventory size mismatch');
  }
  for (const row of records) {
    const {id,slug,title} = row;
    if (typeof id !== 'string' || !id || ids.has(id) || expected.get(slug) !== id ||
        typeof slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(slug) ||
        typeof title !== 'string' || !title.trim() ||
        Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS,slug) ||
        withdrawnCatalogueFallback('/game/' + slug) || !isPublicContentAllowed(row)) {
      throw Error('Invalid public inventory');
    }
    ids.add(id);
    if (needsLivePurchaserPath(row)) live.add(slug);
  }
  const selected = row => !live.has(row.slug);
  const packed = packDocuments({
    columns: GAME_DETAIL_COLUMNS, revision,
    records: records.filter(selected), inventory: inventory.filter(selected),
  });
  return { ...packed, liveSlugs: [...live].sort() };
}

// Pass an already scoped read-only transaction. This helper never switches
// roles, opens a connection, persists a snapshot or reads credentials.
export async function readPublicGameDocuments(tx, { inventory, revision }) {
  if (revision !== visibilityExclusions || !Array.isArray(inventory) ||
      inventory.length === 0 || inventory.length > 10000) throw Error('Invalid inventory contract');
  const [context] = await tx.unsafe(`SELECT current_user AS role,
    row_security_active('public.games') AS rls,
    current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation,
    current_setting('statement_timeout')::interval <= interval '1200 milliseconds'
      AND current_setting('statement_timeout')::interval > interval '0 seconds' AS bounded`);
  if (context?.role !== 'anon' || context.rls !== true || context.ro !== 'on' ||
      context.isolation !== 'repeatable read' || context.bounded !== true) {
    throw Error('Unqualified public snapshot transaction');
  }
  const expected = new Map(inventory.map(({id,slug}) => [id,slug]));
  if (expected.size !== inventory.length) throw Error('Duplicate inventory identity');
  const fields = GAME_DETAIL_COLUMNS.map(column => '"' + column + '"').join(',');
  const records = [];
  let cursor;
  const size = 250;
  for (let page = 0; page <= Math.floor(inventory.length / size); page++) {
    const batch = await tx.unsafe(
      'SELECT row_to_json(g) AS item FROM (SELECT ' + fields + ' FROM public.games ' +
      (cursor ? 'WHERE id > $1::uuid ' : '') + 'ORDER BY id LIMIT 250) g',
      cursor ? [cursor] : [],
    );
    if (batch.length > size) throw Error('Oversized public batch');
    for (const { item } of batch) {
      if (!item || typeof item.id !== 'string' || typeof item.slug !== 'string' ||
          (cursor && item.id <= cursor) || expected.get(item.id) !== item.slug) {
        throw Error('Public inventory changed');
      }
      cursor = item.id;
      records.push(item);
    }
    if (batch.length < size) {
      if (records.length !== inventory.length) throw Error('Incomplete public inventory');
      return records;
    }
  }
  throw Error('Exceeded public inventory budget');
}
