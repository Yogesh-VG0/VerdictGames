// Node 24 offline qualification. Caller supplies the complete independently
// admitted inventory for this generation. No network or live fallback here.
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { createHash } from 'node:crypto';
import {
  GAME_BUILD_COLUMNS,
  GAME_DETAIL_COLUMNS,
  needsLivePurchaserPath,
} from '../../src/lib/services/document-contract.ts';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../../src/lib/utils/game-slug-redirects.mjs';
import { packStudios } from '../../src/lib/services/studio-contract.mjs';
import { slugify } from '../../src/lib/utils/slug-format.mjs';
import {
  reviewedHubMemberships,
  reviewedGameMetadata,
} from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { packDocuments } from './document-pack.mjs';

// Keep the standalone raw reader composable with the packer. Reject extra
// or missing fields before removing observations from a complete API row.
function buildProjection(row) {
  if (Object.hasOwn(row, 'has_player_sample')) return row;
  if (
    Object.keys(row).length !== GAME_DETAIL_COLUMNS.length ||
    GAME_DETAIL_COLUMNS.some((key) => !Object.hasOwn(row, key) || row[key] === undefined)
  ) {
    throw Error('Projection mismatch');
  }
  const present = row.steam_app_id > 0 && row.current_players != null && row.players_updated_at != null;
  return Object.fromEntries(
    GAME_BUILD_COLUMNS.map((key) => [key, key === 'has_player_sample' ? present : row[key]]),
  );
}

export function packPublicGameDocuments({ records: input, inventory, revision }) {
  if (revision !== visibilityExclusions) throw Error('Unrecognized exclusion set');
  const records = input.map(buildProjection);
  const live = new Set();
  const ids = new Set();
  const expected = new Map(inventory.map(({ slug, id }) => [slug, id]));
  if (expected.size !== records.length || inventory.length !== records.length) {
    throw Error('Inventory size mismatch');
  }
  for (const row of records) {
    const { id, slug, title } = row;
    if (
      typeof id !== 'string' ||
      !id ||
      ids.has(id) ||
      expected.get(slug) !== id ||
      typeof slug !== 'string' ||
      !/^[a-z0-9-]{1,100}$/.test(slug) ||
      typeof title !== 'string' ||
      !title.trim() ||
      Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, slug) ||
      withdrawnCatalogueFallback('/game/' + slug) ||
      row.is_adult !== false ||
      !isPublicContentAllowed(row)
    ) {
      throw Error('Invalid public inventory');
    }
    if (
      typeof row.has_player_sample !== 'boolean' ||
      (row.has_player_sample && !(Number.isSafeInteger(row.steam_app_id) && row.steam_app_id > 0))
    ) {
      throw Error('Invalid player sample marker');
    }
    ids.add(id);
    if (needsLivePurchaserPath(row)) live.add(slug);
  }
  const selected = (row) => !live.has(row.slug);
  const packed = packDocuments({
    columns: GAME_BUILD_COLUMNS,
    revision,
    records: records.filter(selected),
    inventory: inventory.filter(selected),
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
// Studio cards are a strict subset of the same anonymous projection.
// Freeze the independently reviewed route inventory before the first await.
// Both passes must use the same ordered list, even if the rows are unchanged.
function documentScope({ inventory, revision, studios }) {
  if (
    studios !== undefined &&
    (!Array.isArray(studios) ||
      !studios.length ||
      studios.length > 10000 ||
      new Set(studios).size !== studios.length ||
      studios.some(
        (slug) =>
          typeof slug !== 'string' ||
          !/^[a-z0-9_-]{1,150}$/.test(slug) ||
          withdrawnCatalogueFallback('/developers/' + slug),
      ))
  ) {
    throw Error('Invalid studio build scope');
  }
  return {
    inventory: inventory?.map(({ id, slug }) => ({ id, slug })),
    revision,
    studios: studios?.slice(),
  };
}

export async function capturePublicDocuments(tx, options) {
  const scope = documentScope(options);
  const { records, stamp } = await publicSnapshot(tx, scope, 'capture');
  const pack = packPublicGameDocuments({ ...scope, records });
  if (!scope.studios) return { ...pack, stamp };
  // Include cards for live purchaser paths, but never prebuild their game pages.
  return { ...pack, stamp, studio: packStudios({ ...scope, records }) };
}

// Offline only. Pin the baseline independently and retain it outside the
// public output. Recheck stamp with checkPublicDocuments before any release.
// An unchanged signature saves row transfer, never the anonymous RLS read.
export async function refreshPublicDocuments(tx, options, previous, pinnedDigest) {
  const scope = documentScope(options);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let prior;
  if (previous !== undefined || pinnedDigest !== undefined) {
    if (!previous || !pinnedDigest || digest(previous) !== pinnedDigest)
      throw Error('Untrusted full snapshot');
    prior = JSON.parse(JSON.stringify(previous));
    if (prior.revision !== scope.revision || !Number.isSafeInteger(prior.started) ||
        prior.started <= 0 || !Array.isArray(prior.rows) ||
        !prior.rows.length || prior.rows.length > 10000)
      throw Error('Invalid full snapshot');
    const pinned = new Map();
    let last;
    for (const { item, signature } of prior.rows) {
      if (!item || typeof item.id !== 'string' || !item.id || typeof item.slug !== 'string' ||
          (last && last >= item.id) ||
          typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature))
        throw Error('Full snapshot inventory changed');
      last = item.id;
      pinned.set(item.id, { item, signature });
    }
    // The new independent admission list determines membership and page
    // boundaries. Never carry a removed or renamed identity forward.
    prior.rows = [...scope.inventory].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(({ id, slug }) => {
        const old = pinned.get(id);
        return old?.item.slug === slug ? old : { item: { id, slug }, signature: null };
      });
  }
  const cache = { prior: prior?.rows, rows: [], reused: 0 };
  const { records, stamp } = await publicSnapshot(tx, scope, 'capture', prior?.started, false, cache);
  const pack = packPublicGameDocuments({ ...scope, records });
  const baseline = { revision: scope.revision, started: stamp.started, rows: cache.rows };
  return {
    ...pack, stamp, baseline, baselineDigest: digest(baseline), reused: cache.reused,
    ...(scope.studios && { studio: packStudios({ ...scope, records }) }),
  };
}

export async function checkPublicDocuments(tx, options, stamp) {
  if (
    !Number.isSafeInteger(stamp?.started) ||
    stamp.started <= 0 ||
    typeof stamp.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(stamp.digest)
  )
    throw Error('Invalid public snapshot stamp');
  const current = await publicSnapshot(tx, documentScope(options), 'check', stamp.started);
  if (current.stamp.digest !== stamp.digest) throw Error('Public projection changed after capture');
}

// Separate entry points keep a partial inventory from qualifying as a full snapshot.
// Never fall back to an unfiltered query when the reviewed sample is invalid.
function pilotScope({ inventory, revision }, limit = 12) {
  if (
    !Array.isArray(inventory) ||
    !inventory.length ||
    inventory.length > limit ||
    new Set(inventory.map((row) => row.slug)).size !== inventory.length ||
    inventory.some(
      ({ id, slug }) =>
        typeof id !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) ||
        typeof slug !== 'string' ||
        !/^[a-z0-9-]{1,100}$/.test(slug),
    )
  ) {
    throw Error('Invalid pilot inventory');
  }
  return { revision, inventory: inventory.map(({ id, slug }) => ({ id, slug })) };
}

// Studio qualification is opt-in and limited to the two reviewed paths.
// The SQL is a superset for these ASCII names. Punctuation can disappear
// inside a word. Neither path has 'and' (generated by &) or i/k (Unicode
// lowercase can introduce those letters). Use the app slugger for equality.
const pilotStudios = ['foam-sword', 'noeye-soft'];
async function verifyPilotStudios(tx, scope, records) {
  const { studios, inventory } = scope;
  if (!studios) return;
  if (reviewedHubMemberships.some((entry) => studios.includes(slugify(entry[4])))) {
    throw Error('Pilot requires additional reviewed credits');
  }
  const patterns = studios.map((slug) => '%' + [...slug.replaceAll('-', '')].join('%') + '%');
  const candidates = await tx.unsafe(
    'SELECT id, developer FROM public.games WHERE developer COLLATE "C" ILIKE $1 ' +
      'OR developer COLLATE "C" ILIKE $2 LIMIT 13',
    patterns,
  );
  if (candidates.length > 12) throw Error('Studio pilot candidate limit');
  const ids = new Map(inventory.map((row) => [row.id, row.slug]));
  const found = new Set();
  for (const { id, developer } of candidates) {
    const slug = slugify(developer);
    if (!studios.includes(slug)) continue;
    const expected = slug === 'foam-sword' ? 'knights-and-bikes' : 'edenwound';
    if (ids.get(id) !== expected || found.has(slug)) throw Error('Incomplete studio pilot membership');
    if (records) {
      const row = records.find((r) => r.id === id);
      if (
        row?.developer !== developer ||
        !row.cover_image ||
        slugify(reviewedGameMetadata(row).developer ?? developer) !== slug
      ) {
        throw Error('Unqualified studio pilot credit');
      }
    }
    found.add(slug);
  }
  if (found.size !== studios.length) throw Error('Missing studio pilot credit');
}

function withStudios(options, limit) {
  const scope = pilotScope(options, limit);
  if (options.studios === undefined) return scope;
  if (
    !Array.isArray(options.studios) ||
    options.studios.length !== 2 ||
    !pilotStudios.every((slug) => options.studios.includes(slug))
  ) {
    throw Error('Invalid studio pilot scope');
  }
  return { ...scope, studios: [...pilotStudios] };
}

export async function capturePublicPilot(tx, options) {
  return captureBounded(tx, withStudios(options));
}

async function captureBounded(tx, scope) {
  const { records, stamp } = await publicSnapshot(tx, scope, 'capture', 0, true);
  const pack = packPublicGameDocuments({ ...scope, records });
  if (pack.liveSlugs.length) {
    throw Error('Pilot requires stable public documents');
  }
  if (!scope.studios) return { ...pack, stamp };
  await verifyPilotStudios(tx, scope, records);
  return { ...pack, stamp, studio: packStudios({ ...scope, records }) };
}

export async function checkPublicPilot(tx, options, stamp) {
  const scope = withStudios(options);
  if (
    !Number.isSafeInteger(stamp?.started) ||
    stamp.started <= 0 ||
    typeof stamp.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(stamp.digest)
  ) {
    throw Error('Invalid pilot stamp');
  }
  const current = await publicSnapshot(tx, scope, 'check', stamp.started, true);
  if (current.stamp.digest !== stamp.digest) throw Error('Pilot projection changed after capture');
  await verifyPilotStudios(tx, scope);
}

// Match the measured release size without broadening the original 12-row pilot.
// This receipt covers only the selected documents. Never use it to certify a
// complete inventory, the developer namespace or a visibility decision.
function selectedScope(options) {
  const scope = withStudios(options, 54);
  if (new Set(scope.inventory.map((row) => row.id)).size !== scope.inventory.length)
    throw Error('Duplicate inventory identity');
  return { ...scope, selected: true };
}

export async function captureSelectedDocuments(tx, options) {
  return captureBounded(tx, selectedScope(options));
}

// Offline only. A digest pinned by the previous accepted build binds each
// stored row to its original database signature. Never hash reserialized JS
// to reproduce PostgreSQL's row_to_json formatting.
export async function refreshSelectedGames(options, previous, pinnedDigest, snapshot) {
  if (options.studios !== undefined) throw Error('Studio namespace must be revalidated separately');
  const scope = selectedScope(options);
  if (scope.revision !== visibilityExclusions) throw Error('Unrecognized exclusion set');
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  if (digest(previous) !== pinnedDigest) throw Error('Untrusted previous snapshot');
  for (const { ctx, page } of [previous, snapshot]) {
    if (
      !Array.isArray(ctx) ||
      ctx.length !== 1 ||
      ctx[0].role !== 'anon' ||
      ctx[0].rls !== true ||
      ctx[0].ro !== 'on' ||
      ctx[0].bounded !== true ||
      ctx[0].isolation !== 'repeatable read' ||
      !Number.isSafeInteger(Number(ctx[0].started)) ||
      Number(ctx[0].started) <= 0 ||
      !Array.isArray(page) ||
      page.length !== scope.inventory.length
    )
      throw Error('Invalid selection snapshot');
  }
  if (Number(snapshot.ctx[0].started) <= Number(previous.ctx[0].started))
    throw Error('Expected a newer selection snapshot');
  let reused = 0;
  const page = snapshot.page.map(({ item, signature }, i) => {
    const prior = previous.page[i];
    if (
      typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/.test(signature) ||
      typeof prior.signature !== 'string' ||
      !/^[a-f0-9]{64}$/.test(prior.signature) ||
      prior.item.id !== item.id ||
      (i && item.id <= previous.page[i - 1].item.id)
    )
      throw Error('Invalid selection order or signature');
    const same = signature === prior.signature;
    if (same !== (Object.keys(item).length === 1)) throw Error('Inconsistent projection delta');
    if (same) reused++;
    return { item: same ? prior.item : item, signature };
  });
  const records = page.map((row) => row.item);
  const pack = packPublicGameDocuments({ ...scope, records });
  if (pack.liveSlugs.length)
    throw Error('Selection requires stable public documents');
  // One ordered page. Its stamp must match a separate post-build database check.
  const expected = new Map(scope.inventory.map(({ id, slug }) => [id, slug]));
  const proof = projectionProof(scope, expected, 'capture', true);
  const pageHash = createHash('sha256');
  for (const row of page) pageHash.update(row.signature);
  proof.update(pageHash.digest('hex'));
  const stamp = { started: Number(snapshot.ctx[0].started), digest: proof.digest('hex') };
  const baseline = structuredClone({ ctx: snapshot.ctx, page });
  return { ...pack, stamp, baseline, baselineDigest: digest(baseline), reused };
}

export async function checkSelectedDocuments(tx, options, stamp) {
  const scope = selectedScope(options);
  const { started, digest } = stamp ?? {};
  if (
    !Number.isSafeInteger(started) ||
    started <= 0 ||
    typeof digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(digest)
  )
    throw Error('Invalid selection stamp');
  const current = await publicSnapshot(tx, scope, 'check', started, true);
  if (current.stamp.digest !== digest) throw Error('Selected projection changed after capture');
  await verifyPilotStudios(tx, scope);
}

function projectionProof({ revision, studios, selected }, expected, mode, pilot) {
  const proof = createHash('sha256')
    .update(revision)
    .update(JSON.stringify([...expected]));
  if (mode !== 'read') proof.update('static-observation-v1');
  if (pilot) {
    proof.update(selected ? 'selected-v1:' + catalogueRevision : 'bounded-pilot-v1');
    if (studios) proof.update(JSON.stringify(studios));
  }
  if (!pilot && studios) proof.update('full-studios-v1').update(JSON.stringify(studios));
  return proof;
}

async function publicSnapshot(
  tx,
  { inventory, revision, studios, selected },
  mode,
  after = 0,
  pilot = false,
  cache,
) {
  if (
    revision !== visibilityExclusions ||
    !Array.isArray(inventory) ||
    inventory.length === 0 ||
    inventory.length > 10000
  )
    throw Error('Invalid inventory contract');
  const [context] = await tx.unsafe(`SELECT current_user AS role,
    (extract(epoch FROM transaction_timestamp())*1000000)::bigint::text AS started,
    row_security_active('public.games') AS rls,
    current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation,
    current_setting('statement_timeout')::interval <= interval '1200 milliseconds'
      AND current_setting('statement_timeout')::interval > interval '0 seconds' AS bounded`);
  if (
    context?.role !== 'anon' ||
    context.rls !== true ||
    context.ro !== 'on' ||
    context.isolation !== 'repeatable read' ||
    context.bounded !== true
  ) {
    throw Error('Unqualified public snapshot transaction');
  }
  const started = Number(context.started);
  if (mode !== 'read' && (!Number.isSafeInteger(started) || started <= after)) {
    throw Error('Required a newer public snapshot transaction');
  }
  const expected = new Map(inventory.map(({ id, slug }) => [id, slug]));
  if (expected.size !== inventory.length) throw Error('Duplicate inventory identity');
  // Bind the exact same projected bytes on both sides of a build. A first
  // sample, loss of a sample, or any ownership change still invalidates it.
  const columns = mode === 'read' ? GAME_DETAIL_COLUMNS : GAME_BUILD_COLUMNS;
  const fields = columns
    .map((column) =>
      column === 'has_player_sample'
        ? '(steam_app_id IS NOT NULL AND steam_app_id > 0 AND current_players IS NOT NULL AND players_updated_at IS NOT NULL) AS has_player_sample'
        : '"' + column + '"',
    )
    .join(',');
  const proof = projectionProof({ revision, studios, selected }, expected, mode, pilot);
  const ids = pilot ? [...expected.keys()] : [];
  const selection = pilot
    ? 'WHERE id IN (' +
      ids.map((_, i) => '$' + (i + 1) + '::uuid').join(',') +
      ') ORDER BY id LIMIT ' +
      (selected ? 54 : 12)
    : null;
  const signature = "encode(sha256(convert_to(row_to_json(g)::text,'UTF8')),'hex')";
  const projection =
    mode === 'check'
      ? 'count(*)::int AS n, max(g.id::text COLLATE "C") AS last, ' +
        'encode(sha256(convert_to(coalesce(string_agg(' +
        signature +
        ", '' ORDER BY g.id), ''),'UTF8')),'hex') AS digest"
      : 'row_to_json(g) AS item' + (mode === 'capture' ? ', ' + signature + ' AS signature' : '');
  // After a long render the first statement may be cold. Start with the
  // capture page size, then scan one contiguous range for each pair. Compute
  // the signature before adding the position, preserving the captured bytes.
  // Include the terminal empty page even at an exact multiple of 250.
  if (mode === 'check' && !pilot && inventory.length >= 750) {
    const ordered = [...expected.keys()].sort();
    const pages = Math.floor(ordered.length / 250) + 1;
    for (let start = 0; start < pages;) {
      const count = start === 0 ? 1 : Math.min(2, pages - start);
      const args = start ? [ordered[start * 250 - 1]] : [];
      const where = start ? 'WHERE id > $1::uuid ' : '';
      const range = ' FROM (SELECT ' + fields + ' FROM public.games ' + where +
        'ORDER BY id LIMIT ' + count * 250 + ') g';
      const query = count === 1
        ? 'SELECT ' + start + ' AS ordinal, ' + projection + range
        : 'WITH signed AS MATERIALIZED (SELECT g.id, ' + signature + ' AS sig, ' +
          '((row_number() OVER (ORDER BY g.id) - 1) / 250)::int AS part' + range + ') ' +
          'SELECT ' + start + ' + p.part AS ordinal, count(s.id)::int AS n, ' +
          'max(s.id::text COLLATE "C") AS last, ' +
          "encode(sha256(convert_to(coalesce(string_agg(s.sig, '' ORDER BY s.id), ''),'UTF8')),'hex') AS digest " +
          'FROM (VALUES (0),(1)) p(part) LEFT JOIN signed s ON s.part=p.part GROUP BY p.part ORDER BY ordinal';
      const rows = await tx.unsafe(query, args);
      if (rows.length !== count) throw Error('Incomplete public projection');
      for (const [index, row] of rows.entries()) {
        const page = start + index;
        const n = Math.min(250, ordered.length - page * 250);
        if (row.ordinal !== page || row.n !== n ||
            row.last !== (n ? ordered[page * 250 + n - 1] : null) ||
            !/^[a-f0-9]{64}$/.test(row.digest ?? '')) throw Error('Public projection changed during verification');
        proof.update(row.digest);
      }
      start += count;
    }
    return { stamp: { started, digest: proof.digest('hex') } };
  }
  const records = [];
  let cursor,
    checked = 0;
  const size = 250;
  for (let page = 0; page <= Math.floor(inventory.length / size); page++) {
    const previous = cache?.prior?.slice(page * size, (page + 1) * size);
    const args = pilot ? ids : cursor ? [cursor] : [];
    const pageSource = ' FROM (SELECT ' + fields + ' FROM public.games ' +
      (selection ?? (cursor ? 'WHERE id > $1::uuid ' : '') + 'ORDER BY id LIMIT 250') + ') g';
    let query = 'SELECT ' + projection + pageSource;
    if (previous) {
      const known = Object.fromEntries(previous.filter(r => r.signature).map(({ item, signature }) => [item.id, signature]));
      // Bind the encoded map as text. Postgres.js serializes a jsonb parameter
      // again, turning the map into a scalar and returning every row as changed.
      args.push(JSON.stringify(known));
      // Project and sign each row once. Only changed rows cross the network
      // in full. The driver still checks the ordered IDs against its baseline.
      query = 'WITH page AS MATERIALIZED (SELECT g.id, row_to_json(g) AS body' + pageSource +
        "), signed AS MATERIALIZED (SELECT id, body, encode(sha256(convert_to(body::text,'UTF8')),'hex') AS signature FROM page)" +
        ' SELECT count(*)::int AS n, max(id::text COLLATE "C") AS last,' +
        " encode(sha256(convert_to(coalesce(string_agg(signature, '' ORDER BY id), ''),'UTF8')),'hex') AS digest," +
        " coalesce(json_agg(json_build_object('id', id, 'signature', signature, 'item', body) ORDER BY id)" +
        ' FILTER (WHERE ($' + args.length + '::text::jsonb ->> id::text) IS DISTINCT FROM signature),' +
        " '[]'::json) AS changes FROM signed";
    }
    const response = await tx.unsafe(query, args);
    const batch = previous ? expandPage(previous, response) : response;
    if (mode === 'check') {
      const { n, last, digest } = batch[0] ?? {};
      if (
        batch.length !== 1 ||
        !Number.isInteger(n) ||
        n < 0 ||
        n > size ||
        typeof digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(digest) ||
        (n === 0
          ? last !== null
          : typeof last !== 'string' || !expected.has(last) || (cursor && last <= cursor))
      ) {
        throw Error('Invalid public snapshot batch');
      }
      checked += n;
      proof.update(digest);
      if (n < size) {
        if (checked !== inventory.length) throw Error('Incomplete public inventory');
        return { stamp: { started, digest: proof.digest('hex') } };
      }
      cursor = last;
      continue;
    }
    const pageHash = createHash('sha256');
    if (batch.length > size) throw Error('Oversized public batch');
    for (const row of batch) {
      let { item } = row;
      const { signature } = row;
      if (previous) {
        const old = cache.prior[records.length];
        if (!old || old.item.id !== row.id) throw Error('Full snapshot page changed');
        if ((item === null) !== (signature === old.signature))
          throw Error('Inconsistent full snapshot signature');
        if (item === null) {
          item = old.item;
          cache.reused++;
        }
        if (item?.id !== row.id) throw Error('Invalid full snapshot replacement');
      }
      if (
        !item ||
        typeof item.id !== 'string' ||
        typeof item.slug !== 'string' ||
        (cursor && item.id <= cursor) ||
        expected.get(item.id) !== item.slug
      ) {
        throw Error('Public inventory changed');
      }
      if (mode !== 'read') {
        if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature))
          throw Error('Invalid projection signature');
        pageHash.update(signature);
      }
      cursor = item.id;
      if (cache) cache.rows.push({ item, signature });
      records.push(item);
    }
    const pageDigest = pageHash.digest('hex');
    if (previous && pageDigest !== response[0].digest) throw Error('Full snapshot page digest mismatch');
    proof.update(pageDigest);
    if (batch.length < size) {
      if (records.length !== inventory.length) throw Error('Incomplete public inventory');
      return { records, stamp: { started, digest: proof.digest('hex') } };
    }
  }
  throw Error('Exceeded public inventory budget');
}


// Rebuild a complete ordered page only from the pinned baseline and changes
// returned in this transaction. The caller recomputes the page digest before
// accepting any of the reconstructed rows, including entirely unchanged pages.
function expandPage(previous, response) {
  const { n, last, changes } = response[0] ?? {};
  if (response.length !== 1 || n !== previous.length || last !== (previous.at(-1)?.item.id ?? null) ||
      !Array.isArray(changes) || changes.length > n) throw Error('Incomplete public inventory page');
  let i = 0;
  const rows = previous.map(({ item, signature }) => {
    const change = changes[i];
    if (change && change.id === item.id) {
      if (!change.item || change.item.id !== item.id) throw Error('Invalid changed record');
      i++;
      return change;
    }
    if (!signature) throw Error('Missing new public record');
    return { id: item.id, signature, item: null };
  });
  if (i !== changes.length) throw Error('Unadmitted or unordered public records');
  return rows;
}
