import { createHash } from 'node:crypto';

export const developerCardColumns =
  'id,slug,title,description,is_adult,developer,steam_app_id,rawg_id,igdb_id,cover_image,platforms,genres,tags,release_date,release_status,is_provisional,score,verdict_label,verdict_score,confidence,review_count,critic_score,igdb_rating,rawg_metacritic,steam_total_count,user_score,score_source';
const columns = developerCardColumns.split(',');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The inventory and allowed hub paths come from an independent public read.
// Studio cards never include purchaser summaries or private profile fields.
export function packStudios({ records, inventory, studios, revision }) {
  const expected = new Map(inventory.map((r) => [r.id, r.slug]));
  if (!records.length || records.length !== expected.size || inventory.length !== expected.size) {
    throw Error('Incomplete studio inventory');
  }
  const rows = records
    .map((row) => {
      if (!expected.has(row.id) || expected.get(row.id) !== row.slug)
        throw Error('Studio identity mismatch');
      expected.delete(row.id);
      return Object.fromEntries(columns.map((k) => [k, row[k]]));
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const data = Buffer.from(JSON.stringify({ revision, studios, rows }));
  const fingerprint = hash(data);
  parseStudios(data, fingerprint, revision);
  return { data, fingerprint };
}

export function parseStudios(data, fingerprint, revision) {
  if (hash(data) !== fingerprint || !/^[a-f0-9]{64}$/.test(revision))
    throw Error('Studio digest mismatch');
  const input = JSON.parse(data.toString('utf8'));
  const { studios, rows } = input;
  if (
    input.revision !== revision ||
    Object.keys(input).length !== 3 ||
    !Array.isArray(studios) ||
    !studios.length ||
    studios.length > 10000 ||
    new Set(studios).size !== studios.length ||
    studios.some((s) => typeof s !== 'string' || !/^[a-z0-9_-]{1,150}$/.test(s)) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 10000 ||
    new Set(rows.map((r) => r.slug)).size !== rows.length
  )
    throw Error('Invalid studio manifest');
  for (const [i, r] of rows.entries()) {
    if (
      typeof r.id !== 'string' ||
      !r.id ||
      (i && rows[i - 1].id >= r.id) ||
      typeof r.slug !== 'string' ||
      !/^[a-z0-9-]{1,100}$/.test(r.slug) ||
      r.is_adult !== false ||
      typeof r.title !== 'string' ||
      !r.title.trim() ||
      (r.developer !== null && typeof r.developer !== 'string') ||
      Object.keys(r).length !== columns.length ||
      columns.some((k) => !Object.hasOwn(r, k))
    ) {
      throw Error('Invalid studio projection');
    }
  }
  return { studios, rows };
}
