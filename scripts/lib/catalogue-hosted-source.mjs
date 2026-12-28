import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const aad = Buffer.from('Yogesh-VG0/VerdictGames:main:source:v1:' + catalogueRevision);
const limit = 12 * 1024 ** 2;
function key(value) {
  if (!/^[0-9a-f]{64}$/.test(value || '')) throw Error('Missing checkpoint secret');
  return Buffer.from(value, 'hex');
}

// Only an encrypted anonymous source projection may leave a runner. This is
// never evidence that a generation is active, fresh or cleared for serving.
export function sealSource(record, secret) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret), nonce);
  cipher.setAAD(aad);
  const body = cipher.update(gzipSync(JSON.stringify(record)));
  const bytes = Buffer.concat([nonce, body, cipher.final(), cipher.getAuthTag()]);
  if (bytes.length > limit) throw Error('Source checkpoint too large');
  return bytes;
}

export function restoreSource(bytes, secret, now = Date.now()) {
  return openSource(bytes, secret, now, 48);
}

// A recovery seed is only input to a new anonymous capture. Never return a
// stale browser graph, release, page, or authority to bypass the current RLS.
export function recoverySeed(bytes, secret, now = Date.now()) {
  const { baseline, pinnedDigest, trials } = openSource(bytes, secret, now, 7 * 24);
  return { baseline, pinnedDigest, trials };
}

function openSource(bytes, secret, now, hours) {
  if (bytes.length < 29 || bytes.length > limit) throw Error('Invalid checkpoint length');
  const decipher = createDecipheriv('aes-256-gcm', key(secret), bytes.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(-16));
  const body = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  const record = JSON.parse(gunzipSync(body, { maxOutputLength: 64 * 1024 ** 2 }));
  const { baseline, pinnedDigest } = record;
  if (!Number.isSafeInteger(baseline?.started) || baseline.started > now * 1000 ||
      now * 1000 - baseline.started > hours * 3600e6 ||
      digest(JSON.stringify(baseline)) !== pinnedDigest) throw Error('Untrusted source checkpoint');
  return record;
}

// A separate keyset read decides membership. For stable pages transfer a
// digest only, including the page length and final cursor. Changed pages
// supply their full ordered identifiers in the same anonymous transaction.
export async function inventoryFor(tx, baseline) {
  const known = baseline?.rows.map(({ item: { id, slug } }) => ({ id, slug })) ?? [];
  const result = [];
  let cursor = '00000000-0000-0000-0000-000000000000';
  for (let page = 0; page <= 20; page++) {
    const prior = known.slice(page * 500, page * 500 + 500);
    const hash = rows => digest(rows.map(x => x.id + ':' + x.slug).join('\n'));
    const [r] = await tx.unsafe(`
      WITH page AS MATERIALIZED (
        SELECT id, slug FROM public.games WHERE id > $1::uuid ORDER BY id LIMIT 500
      ), summary AS (
        SELECT count(*)::int AS n, encode(sha256(convert_to(coalesce(
          string_agg(id::text || ':' || slug, chr(10) ORDER BY id), ''), 'UTF8')), 'hex') AS fingerprint FROM page
      )
      SELECT n, fingerprint, CASE WHEN fingerprint <> $2::text THEN
        (SELECT json_agg(page ORDER BY id) FROM page) END AS changed FROM summary`, [cursor, hash(prior)]);
    const rows = r.changed ?? (r.n ? prior : []);
    if (rows.length !== r.n || r.n > 500 || hash(rows) !== r.fingerprint) throw Error('Invalid inventory page');
    for (const row of rows) {
      if (row.id <= cursor || !/^[a-z0-9-]{1,100}$/.test(row.slug)) throw Error('Invalid inventory row');
      result.push(row);
      cursor = row.id;
    }
    if (r.n < 500 && result.length && result.length <= 10000) return result;
  }
  throw Error('Unexpected public inventory size');
}

export function connectionOptions(value, project, ca) {
  const url = new URL(value);
  const pooled = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
    url.username.endsWith('.' + project);
  const direct = url.hostname === 'db.' + project + '.supabase.co';
  if (!/^[a-z0-9]{20}$/.test(project) || !(pooled || direct) || !url.password ||
      !['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname !== '/postgres' ||
      !['', '5432', '6543'].includes(url.port)) throw Error('Wrong database binding');
  if (!ca?.includes('-----BEGIN CERTIFICATE-----')) throw Error('Missing trusted source CA');
  return {
    host: url.hostname, port: Number(url.port || 5432), user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password), database: 'postgres', max: 1, prepare: false,
    fetch_types: false, connect_timeout: 8, ssl: { rejectUnauthorized: true, servername: url.hostname, ca }, onnotice() {},
  };
}

// Bound variable-sized projections in PostgreSQL before they cross the
// network. This meter covers response payloads, not provider billing.
export async function boundedProjection(tx, meter, query, args = []) {
  const remaining = meter.limit - meter.bytes;
  if (!Number.isSafeInteger(remaining) || remaining < 2 || remaining > 39000000)
    throw Error('Read budget');
  const [response] = await tx.unsafe(
    'WITH projected AS MATERIALIZED (' + query + '), ' +
    "payload AS MATERIALIZED (SELECT coalesce(json_agg(projected)::text, '[]') AS body FROM projected) " +
    'SELECT CASE WHEN octet_length(body) <= $' + (args.length + 1) +
    '::int THEN body END AS permitted FROM payload', [...args, remaining]);
  if (typeof response?.permitted !== 'string') throw Error('Read budget');
  meter.bytes += Buffer.byteLength(response.permitted);
  if (meter.bytes > meter.limit) throw Error('Read budget');
  const rows = JSON.parse(response.permitted);
  if (!Array.isArray(rows)) throw Error('Unexpected projection');
  return rows;
}

export async function anonymousRead(sql, meter, job) {
  return sql.begin('isolation level repeatable read read only', async tx => {
    await tx.unsafe("set local statement_timeout='1200ms'");
    await tx.unsafe("set local lock_timeout='100ms'");
    await tx.unsafe("set local transaction_timeout='75s'");
    await tx.unsafe('set local role anon');
    const [context] = await tx.unsafe("select current_user as role, row_security_active('public.games') as rls, current_setting('transaction_read_only') as ro");
    if (context.role !== 'anon' || !context.rls || context.ro !== 'on') throw Error('Unsafe reader');
    return job({ async unsafe(query, args) {
      if (++meter.queries > 95) throw Error('Statement budget');
      if (/row_to_json|json_agg/i.test(query)) return boundedProjection(tx, meter, query, args);
      const rows = await tx.unsafe(query, args);
      meter.bytes += Buffer.byteLength(JSON.stringify(rows));
      if (meter.bytes > meter.limit) throw Error('Read budget');
      return rows;
    } });
  });
}
