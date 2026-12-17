import { discoveryBrowseQuery } from '../edge/discovery-browse.mjs';

// A generation must swap this table with its game/ordinary facet tables.
// The sealed logical rows remain unchanged. Never mix two physical layouts.
const blockSize = 32;
export const chartBlockSchema = `CREATE TABLE chart_block (
  last_key TEXT NOT NULL, last_rank INTEGER NOT NULL, entries TEXT NOT NULL
    CHECK (json_valid(entries) AND json_array_length(entries) BETWEEN 1 AND 32),
  PRIMARY KEY(last_key,last_rank)) WITHOUT ROWID`;

export function packChartBlocks(postings) {
  const encoder = new TextEncoder();
  const keys = new Map();
  const rows = [];
  for (const [kind,key,rank,id] of postings) {
    if (kind !== 'chart' || typeof key !== 'string' || !key || key.includes('\0') ||
        !Number.isSafeInteger(rank) || rank <= 0 || typeof id !== 'string' || !id)
      throw Error('Invalid chart posting');
    if (key === 'verdict-250' || key.startsWith('verdict-250-')) continue;
    if (!keys.has(key)) {
      const bytes = encoder.encode(key);
      if (new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) !== key) throw Error('Invalid chart key');
      keys.set(key, bytes);
    }
    rows.push([key,rank,id]);
  }
  // Match SQLite BINARY collation even for non-BMP developer names.
  rows.sort(([a,r],[b,s]) => {
    if (a === b) return r - s;
    const x = keys.get(a), y = keys.get(b);
    for (let i = 0; i < Math.min(x.length,y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x.length - y.length;
  });
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0] === rows[i-1][0] && rows[i][1] === rows[i-1][1]) throw Error('Duplicate chart rank');
  }
  const blocks = [];
  for (let i = 0; i < rows.length; i += blockSize) {
    const chunk = rows.slice(i,i + blockSize);
    const [key, rank] = chunk.at(-1);
    const entries = JSON.stringify(chunk);
    if (encoder.encode(entries).length > 128000) throw Error('Chart block too large');
    blocks.push([key,rank,entries]);
  }
  return blocks;
}

// Only substitute the leading chart scan. All additional predicates must
// continue to use the ordinary indexed facets and canonical game ranks.
export function packedDiscoveryQuery(request, identitySql, table = 'chart_block') {
  if (typeof table !== 'string' || !(table === 'chart_block' || /^isolated_chart_[0-9a-f]{64}$/.test(table)))
    throw Error('Invalid chart table');
  const query = discoveryBrowseQuery(request, identitySql);
  const [kind,key] = request.filters[0];
  if (kind !== 'chart' || request.chart === 'verdict-250') return query;
  const lead = 'SELECT rank, game_id FROM facet';
  if (!query.sql.startsWith('WITH ') || query.sql.split(lead).length !== 2)
    throw Error('Unsupported chart scan');
  const limit = Number(query.sql.match(/rank>\? ORDER BY rank LIMIT (\d+)/)?.[1]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 65) throw Error('Invalid chart limit');
  // The first block may contain only one remaining posting. Seek by the
  // last tuple and include enough subsequent blocks for the entire window.
  const blocks = 1 + Math.ceil((limit - 1) / blockSize);
  const sql = `WITH chart_slice AS MATERIALIZED (
      SELECT entries FROM ${table} WHERE (last_key,last_rank) > (?,?)
      ORDER BY last_key,last_rank LIMIT ${blocks}
    ), chart_rows AS NOT MATERIALIZED (
      SELECT 'chart' AS kind, j.value->>0 AS key, j.value->>1 AS rank, j.value->>2 AS game_id
      FROM chart_slice CROSS JOIN json_each(chart_slice.entries) j
    ), ${query.sql.slice(5).replace(lead,lead.replace('FROM facet','FROM chart_rows'))}`;
  return { sql, params: [key,request.rank,...query.params] };
}
