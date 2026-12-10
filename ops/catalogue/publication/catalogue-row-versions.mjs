import assert from "node:assert/strict";
import { currentPublicGameColumns } from "../database/public-catalogue-projection.mjs";
import { cataloguePageSizes } from "./read-offline-catalogue.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digits = /^(0|[1-9][0-9]{0,19})$/;
const tid = /^\([0-9]{1,10},[0-9]{1,5}\)$/;
const xidModulus = 1n << 32n;
const maxReplayXids = 1_000_000n;
export const censusLimit = 1024;
const maxRows = { games: 20_000, players: 300_000, mobile: 20_000 };
export const versionedDatasets = {
  games: { table: "public.games", columns: currentPublicGameColumns },
  players: { table: "public.player_snapshots", columns: ["id", "game_id", "recorded_at", "player_count"] },
  mobile: { table: "public.mobile_store_listings", columns: ["id", "game_id", "store", "is_verified"], where: "t.is_verified" },
};

function clock(value) {
  assert.ok(digits.test(value?.xmin ?? "") && digits.test(value?.xmax ?? "") &&
    BigInt(value.xmin) >= 3n && BigInt(value.xmin) <= BigInt(value.xmax), "Invalid source transaction horizon");
  return { xmin: BigInt(value.xmin), xmax: BigInt(value.xmax) };
}

function versionOf(row) {
  assert.ok(uuid.test(row?.id ?? "") && digits.test(row?.relation ?? "") && tid.test(row?.tuple ?? "") &&
    digits.test(row?.version ?? "") && BigInt(row.version) > 0n && BigInt(row.version) < xidModulus,
  "Invalid source tuple version");
  return [row.relation, row.tuple, row.version].join("/");
}

function comparableBinding(value) {
  assert.ok(value && /^[a-f0-9]{64}$/.test(value.identitySha256 ?? ""), "Missing source relation binding");
  return value.identitySha256;
}

/** A new transaction with the same low XID bits could reuse a cached tuple address. */
export function mayReuseCatalogueVersion(cached, current, before, closing) {
  if (!cached || versionOf(cached) !== versionOf(current)) return false;
  const start = clock(before);
  const end = clock(closing);
  assert.ok(end.xmax >= start.xmax && end.xmax - start.xmin <= maxReplayXids, "Source replay horizon exceeded");
  const version = BigInt(current.version);
  if (version < 3n) return false;
  const offset = (version - start.xmin % xidModulus + xidModulus) % xidModulus;
  return start.xmin + offset >= end.xmax;
}

/** Bind cached bytes to the same primary instance, relation layout, role and row policy. */
export async function readCatalogueVersionBinding(tx) {
  const [snapshot] = await tx`SELECT
    pg_snapshot_xmin(pg_current_snapshot())::text AS xmin,
    pg_snapshot_xmax(pg_current_snapshot())::text AS xmax,
    pg_postmaster_start_time()::text AS started,
    pg_is_in_recovery() AS standby, current_user::text AS role,
    (SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
      FROM pg_roles WHERE rolname=current_user) AS restricted,
    current_database() AS database, current_setting('server_version_num') AS server_version,
    current_setting('row_security') AS row_security,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid`;
  clock(snapshot);
  assert.ok(snapshot.standby === false && snapshot.row_security === "on", "Expected the primary with row security enabled");
  const relationNames = Object.values(versionedDatasets).map(spec => spec.table);
  const relations = await tx`SELECT n.nspname || '.' || c.relname AS name,c.oid::text,
    pg_relation_filenode(c.oid)::text AS file,c.relfrozenxid::text AS frozen,c.relkind::text,
    c.relpersistence::text,c.relrowsecurity,c.relforcerowsecurity,c.relhassubclass,c.relhasrules,
    (SELECT jsonb_agg(jsonb_build_array(a.attnum,a.attname,a.atttypid::text,a.atttypmod,a.attcollation::text,
      a.attisdropped,a.attgenerated::text,a.atthasmissing,a.attmissingval::text,pg_get_expr(d.adbin,d.adrelid))
      ORDER BY a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0) AS attributes,
    (SELECT jsonb_agg(jsonb_build_array(p.polname,p.polcmd::text,p.polpermissive,p.polroles,
      pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname)
      FROM pg_policy p WHERE p.polrelid=c.oid) AS policies
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname || '.' || c.relname IN ${tx(relationNames)}
    ORDER BY name`;
  assert.ok(relations.length === relationNames.length && relations.every(row => row.relkind === "r" &&
    row.relpersistence === "p" && row.file && !row.relhassubclass && !row.relhasrules),
  "Versioned capture requires plain permanent, non-inherited source relations");
  const { xmin, xmax, ...instance } = snapshot;
  return { identitySha256: migrationDigest({ instance, relations }), xmin, xmax,
    role: snapshot.role, restricted: snapshot.restricted };
}

export async function assertCatalogueCaptureVisibility(tx) {
  const relationNames = Object.values(versionedDatasets).map(spec => spec.table);
  const [result] = await tx`SELECT count(*)::int AS covered FROM pg_policy incumbent
    JOIN pg_class c ON c.oid=incumbent.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname || '.' || c.relname IN ${tx(relationNames)}
      AND incumbent.polname='scoped_public_catalogue_read'
      AND NOT incumbent.polpermissive AND incumbent.polcmd='r'
      AND (SELECT oid FROM pg_roles WHERE rolname='anon')=ANY(incumbent.polroles)
      AND row_security_active(c.oid)
      AND EXISTS (SELECT 1 FROM pg_policy capture WHERE capture.polrelid=c.oid AND NOT capture.polpermissive
        AND capture.polcmd='r' AND capture.polqual::text=incumbent.polqual::text
        AND ((SELECT oid FROM pg_roles WHERE rolname=current_user)=ANY(capture.polroles)))`;
  assert.equal(result?.covered, relationNames.length, "Restricted reader must preserve the incumbent source visibility policies");
}

export async function readCatalogueVersionPage(tx, dataset, { cursor = null, ids, census = false, limit, pilot = false } = {}) {
  const spec = versionedDatasets[dataset];
  assert.ok(spec && (cursor === null || uuid.test(cursor)) &&
    (!ids || !census && cursor === null && ids.length > 0 && ids.length <= cataloguePageSizes[dataset] &&
      ids.every(id => uuid.test(id)) && new Set(ids).size === ids.length), "Invalid versioned catalogue page");
  const maximum = census ? censusLimit : cataloguePageSizes[dataset];
  const size = limit ?? maximum;
  assert.ok(Number.isInteger(size) && size > 0 && size <= maximum, "Invalid version page size");
  const payload = census ? "" : ", to_jsonb(data) AS payload";
  const attributes = spec.columns.map(column => dataset === "players" && column === "recorded_at"
    ? "t.recorded_at::text AS recorded_at" : "t.\"" + column + "\"").join(",");
  const lateral = census ? "" : " CROSS JOIN LATERAL (SELECT " + attributes + ") data";
  const values = ids ?? (cursor === null ? [] : [cursor]);
  const bound = ids ? " AND t.id IN (" + ids.map((_, i) => "$" + (i + 1) + "::uuid").join(",") + ")"
    : cursor === null ? "" : " AND t.id > $1::uuid";
  assert.ok(!pilot || dataset === "games" && size <= 25 && cursor === null && !ids, "Invalid pilot page");
  const filter = pilot ? "t.is_adult IS NOT TRUE" : spec.where ?? "true";
  const rows = await tx.unsafe("SELECT t.id::text AS id,t.tableoid::text AS relation,t.ctid::text AS tuple,t.xmin::text AS version" +
    payload + " FROM " + spec.table + " t" + lateral + " WHERE " + filter + bound +
    " ORDER BY t.id LIMIT " + size, values);
  return validateVersionPage(rows, { cursor, size, census });
}

export function validateVersionPage(rows, { cursor = null, size, census }) {
  assert.ok(Array.isArray(rows) && rows.length <= size && Buffer.byteLength(JSON.stringify(rows)) <= 2_000_000,
    "Versioned source page exceeded its row or byte limit");
  for (const row of rows) {
    versionOf(row);
    assert.ok(cursor === null || row.id > cursor, "Source cursor did not advance");
    assert.ok(census ? row.payload === undefined : row.payload?.id === row.id, "Versioned payload identity changed");
    cursor = row.id;
  }
  return rows;
}

export function indexCatalogueBaseline(dataset, pages, closing) {
  const result = new Map();
  let cursor = null;
  let complete = false;
  for (const page of pages) {
    assert.ok(!complete && page.cursor === cursor && page.dataset === dataset &&
      comparableBinding(page.binding) === comparableBinding(closing), "Baseline binding or page sequence changed");
    const start = clock(page.binding);
    const end = clock(closing);
    assert.ok(end.xmax >= start.xmax && end.xmax - start.xmin <= maxReplayXids, "Source replay horizon exceeded");
    for (const row of validateVersionPage(page.rows, { cursor, size: cataloguePageSizes[dataset], census: false })) {
      result.set(row.id, { row, binding: page.binding });
      cursor = row.id;
    }
    complete = page.rows.length < cataloguePageSizes[dataset];
    assert.ok(result.size <= maxRows[dataset], "Baseline exceeded source row capacity");
  }
  assert.ok(complete, "Baseline scan is incomplete");
  return result;
}

/** Membership comes exclusively from the closing census, including deletes and filter changes. */
export async function reconstructCataloguePage(dataset, baseline, closing, tokens, refetch) {
  const byId = new Map();
  const missing = [];
  for (const token of tokens) {
    const prior = baseline.get(token.id);
    if (prior && mayReuseCatalogueVersion(prior.row, token, prior.binding, closing)) byId.set(token.id, prior.row);
    else missing.push(token);
  }
  const max = cataloguePageSizes[dataset];
  for (let offset = 0; offset < missing.length; offset += max) {
    const requested = missing.slice(offset, offset + max);
    const received = await refetch(requested.map(row => row.id));
    assert.deepEqual(received.map(row => [row.id, versionOf(row)]), requested.map(row => [row.id, versionOf(row)]),
      "Changed-row payload is outside the closing snapshot");
    for (const row of received) byId.set(row.id, row);
  }
  return tokens.map(row => byId.get(row.id).payload);
}

export function assertClosingRowBudget(dataset, count) {
  assert.ok(count <= maxRows[dataset], "Closing census exceeded source row capacity");
}
