// Node 24 offline qualification. Caller supplies the complete independently
// admitted inventory for this generation. No network or live fallback here.
import { createHash } from 'node:crypto';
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
export async function readPublicGameDocuments(tx, options) {
  return (await publicSnapshot(tx, options, 'read')).records;
}

// Offline rehearsal only. Capture the database's exact projected bytes before
// driver JSON conversion. Compare in a NEW anonymous transaction after rendering.
// This detects drift up to that snapshot. Serving still requires live admission.
export async function capturePublicDocuments(tx, options) {
  const {records, stamp} = await publicSnapshot(tx, options, 'capture');
  return { ...packPublicGameDocuments({ ...options, records }), stamp };
}

export async function checkPublicDocuments(tx, options, stamp) {
  if (!Number.isSafeInteger(stamp?.started) || stamp.started<=0 ||
      typeof stamp.digest !== 'string' || !/^[0-9a-f]{64}$/.test(stamp.digest)) throw Error('Invalid public snapshot stamp');
  const current = await publicSnapshot(tx, options, 'check', stamp.started);
  if (current.stamp.digest !== stamp.digest) throw Error('Public projection changed after capture');
}

// Separate entry points keep a partial inventory from qualifying as a full snapshot.
// Never fall back to an unfiltered query when the reviewed sample is invalid.
function pilotScope({inventory, revision}) {
  if (!Array.isArray(inventory) || !inventory.length || inventory.length > 12 ||
      new Set(inventory.map(row => row.slug)).size !== inventory.length ||
      inventory.some(({id,slug}) => typeof id !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) ||
        typeof slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(slug))) {
    throw Error('Invalid pilot inventory');
  }
  return {revision, inventory:inventory.map(({id,slug}) => ({id,slug}))};
}

export async function capturePublicPilot(tx, options) {
  const scope = pilotScope(options);
  const {records, stamp} = await publicSnapshot(tx, scope, 'capture', 0, true);
  const pack = packPublicGameDocuments({...scope, records});
  if (pack.liveSlugs.length || records.some(row => row.is_adult !== false)) {
    throw Error('Pilot requires stable public documents');
  }
  return {...pack, stamp};
}

export async function checkPublicPilot(tx, options, stamp) {
  const scope = pilotScope(options);
  if (!Number.isSafeInteger(stamp?.started) || stamp.started <= 0 ||
      typeof stamp.digest !== 'string' || !/^[0-9a-f]{64}$/.test(stamp.digest)) {
    throw Error('Invalid pilot stamp');
  }
  const current = await publicSnapshot(tx, scope, 'check', stamp.started, true);
  if (current.stamp.digest !== stamp.digest) throw Error('Pilot projection changed after capture');
}

async function publicSnapshot(tx, { inventory, revision }, mode, after = 0, pilot = false) {
  if (revision !== visibilityExclusions || !Array.isArray(inventory) ||
      inventory.length === 0 || inventory.length > 10000) throw Error('Invalid inventory contract');
  const [context] = await tx.unsafe(`SELECT current_user AS role,
    (extract(epoch FROM transaction_timestamp())*1000000)::bigint::text AS started,
    row_security_active('public.games') AS rls,
    current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation,
    current_setting('statement_timeout')::interval <= interval '1200 milliseconds'
      AND current_setting('statement_timeout')::interval > interval '0 seconds' AS bounded`);
  if (context?.role !== 'anon' || context.rls !== true || context.ro !== 'on' ||
      context.isolation !== 'repeatable read' || context.bounded !== true) {
    throw Error('Unqualified public snapshot transaction');
  }
  const started = Number(context.started);
  if (mode !== 'read' && (!Number.isSafeInteger(started) || started<=after)) {
    throw Error('Required a newer public snapshot transaction');
  }
  const expected = new Map(inventory.map(({id,slug}) => [id,slug]));
  if (expected.size !== inventory.length) throw Error('Duplicate inventory identity');
  const fields = GAME_DETAIL_COLUMNS.map(column => '"' + column + '"').join(',');
  const proof = createHash('sha256').update(revision).update(JSON.stringify([...expected]));
  if (pilot) proof.update('bounded-pilot-v1');
  const ids = pilot ? [...expected.keys()] : [];
  const selection = pilot
    ? 'WHERE id IN (' + ids.map((_,i) => '$' + (i+1) + '::uuid').join(',') + ') ORDER BY id LIMIT 12'
    : null;
  const signature = "encode(sha256(convert_to(row_to_json(g)::text,'UTF8')),'hex')";
  const projection = mode === 'check'
    ? "count(*)::int AS n, max(g.id::text COLLATE \"C\") AS last, " +
      "encode(sha256(convert_to(coalesce(string_agg(" + signature + ", '' ORDER BY g.id), ''),'UTF8')),'hex') AS digest"
    : 'row_to_json(g) AS item' + (mode === 'capture' ? ', ' + signature + ' AS signature' : '');
  const records = [];
  let cursor, checked = 0;
  const size = 250;
  for (let page = 0; page <= Math.floor(inventory.length / size); page++) {
    const batch = await tx.unsafe(
      'SELECT ' + projection + ' FROM (SELECT ' + fields + ' FROM public.games ' +
      (selection ?? ((cursor ? 'WHERE id > $1::uuid ' : '') + 'ORDER BY id LIMIT 250')) + ') g',
      pilot ? ids : cursor ? [cursor] : [],
    );
    if (mode === 'check') {
      const { n, last, digest } = batch[0] ?? {};
      if (batch.length !== 1 || !Number.isInteger(n) || n<0 || n>size ||
          typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) ||
          (n===0 ? last!==null : typeof last!=='string' || !expected.has(last) || (cursor && last<=cursor))) {
        throw Error('Invalid public snapshot batch');
      }
      checked += n;
      proof.update(digest);
      if (n < size) {
        if (checked !== inventory.length) throw Error('Incomplete public inventory');
        return {stamp:{started,digest:proof.digest('hex')}};
      }
      cursor = last;
      continue;
    }
    const pageHash = createHash('sha256');
    if (batch.length > size) throw Error('Oversized public batch');
    for (const { item, signature } of batch) {
      if (!item || typeof item.id !== 'string' || typeof item.slug !== 'string' ||
          (cursor && item.id <= cursor) || expected.get(item.id) !== item.slug) {
        throw Error('Public inventory changed');
      }
      if (mode !== 'read') {
        if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) throw Error('Invalid projection signature');
        pageHash.update(signature);
      }
      cursor = item.id;
      records.push(item);
    }
    proof.update(pageHash.digest('hex'));
    if (batch.length < size) {
      if (records.length !== inventory.length) throw Error('Incomplete public inventory');
      return { records, stamp:{started,digest:proof.digest('hex')} };
    }
  }
  throw Error('Exceeded public inventory budget');
}
