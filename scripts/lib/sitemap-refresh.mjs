import { createHash } from 'node:crypto';
import { explicitContentPostgresPattern } from '../../src/lib/utils/public-safety.mjs';
import {
  isCompleteSitemapSnapshot, sitemapRowPaths, SITEMAP_CHECKPOINT_KEY, SITEMAP_MAX_PATHS,
  SITEMAP_MAX_SNAPSHOT_BYTES, SITEMAP_PAGE_SIZE, SITEMAP_REFRESH_MS, SITEMAP_SNAPSHOT_KEY, SITEMAP_TABLES,
} from '../../src/lib/seo/sitemap-snapshot.mjs';

const maxPages = 6;

async function readRows(tx, table, { cursor, ids } = {}) {
  const filter = ids ? tx`AND id IN ${tx(ids)}` : cursor ? tx`AND id > ${cursor}::uuid` : tx``;
  await tx`SET LOCAL ROLE anon`;
  const rows = await (table === 'games' ? tx`
    SELECT id, slug, title, developer, steam_app_id, nullif(cover_image, '') IS NOT NULL AS has_art,
      genres, tags, coalesce(description COLLATE "C" ~* ${explicitContentPostgresPattern}, false) AS unsafe_description
    FROM public.games WHERE true ${filter} ORDER BY id LIMIT ${SITEMAP_PAGE_SIZE}`
    : table === 'lists' ? tx`SELECT id, slug FROM public.lists WHERE is_public ${filter} ORDER BY id LIMIT ${SITEMAP_PAGE_SIZE}`
    : tx`SELECT id, username FROM public.profiles WHERE true ${filter} ORDER BY id LIMIT ${SITEMAP_PAGE_SIZE}`);
  await tx`RESET ROLE`;
  return rows;
}

async function storeMembers(tx, table, rows, replaced) {
  if (replaced?.length) await tx`DELETE FROM catalogue_source.sitemap_members
    WHERE dataset = ${table} AND entity_id IN ${tx(replaced)}`;
  const members = rows.flatMap(row => {
    const paths = sitemapRowPaths(table, row);
    return paths.length ? [{ dataset: table, entity_id: row.id, paths }] : [];
  });
  // Convert JSON arrays on the server so this also works with fetch_types disabled.
  if (members.length) await tx`INSERT INTO catalogue_source.sitemap_members (dataset, entity_id, paths)
    SELECT dataset, entity_id, paths
    FROM jsonb_to_recordset(${tx.json(members)}::jsonb) AS member(dataset text, entity_id uuid, paths text[])
    ON CONFLICT (dataset, entity_id) DO UPDATE SET paths = EXCLUDED.paths
    WHERE sitemap_members.paths IS DISTINCT FROM EXCLUDED.paths`;
}

async function save(tx, key, value) {
  await tx`INSERT INTO public.gx_cache (feed_key, payload, fetched_at, updated_at)
    VALUES (${key}, ${tx.json(value)}, now(), now())
    ON CONFLICT (feed_key) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = now(), updated_at = now()`;
}

export async function refreshSitemapSnapshot(sql, bootstrapDigest = process.env.SITEMAP_BOOTSTRAP_PATHS_SHA256) {
  return sql.begin('isolation level repeatable read', async tx => {
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '300ms'`;
    const [{ acquired }] = await tx`SELECT pg_try_advisory_xact_lock(1146639191, 741) AS acquired`;
    if (!acquired) return { outcome: 'already-running' };

    const [{ sitemap_revision: head, withdrawal_revision: withdrawal }] = await tx`
      SELECT sitemap_revision::text, withdrawal_revision::text FROM catalogue_source.checkpoint WHERE singleton`;
    const [published] = await tx`SELECT fetched_at, payload->>'sitemapRevision' AS revision
      FROM public.gx_cache WHERE feed_key = ${SITEMAP_SNAPSHOT_KEY}`;
    const age = published ? Date.now() - Date.parse(published.fetched_at) : Infinity;
    if (published?.revision === head && age >= 0 && age < SITEMAP_REFRESH_MS) {
      return { outcome: 'current' };
    }
    const [stored] = await tx`SELECT payload FROM public.gx_cache WHERE feed_key = ${SITEMAP_CHECKPOINT_KEY}`;
    if (!stored && (published || (await tx`SELECT 1 FROM catalogue_source.sitemap_members LIMIT 1`).length)) {
      throw new Error('Missing sitemap checkpoint for existing state');
    }
    const checkpoint = stored?.payload ?? { phase: 0, cursor: null, revision: head };
    const { phase, cursor, revision } = checkpoint;
    if (!Number.isInteger(phase) || phase < 0 || phase > SITEMAP_TABLES.length ||
        (cursor !== null && !/^[a-f0-9-]{36}$/i.test(cursor)) ||
        typeof revision !== 'string' || !/^\d+$/.test(revision) || BigInt(revision) > BigInt(head)) {
      throw new Error('Invalid sitemap checkpoint');
    }

    let scanned = 0;
    if (checkpoint.phase < SITEMAP_TABLES.length) {
      for (let page = 0; page < maxPages && checkpoint.phase < SITEMAP_TABLES.length; page++) {
        const table = SITEMAP_TABLES[checkpoint.phase];
        const rows = await readRows(tx, table, { cursor: checkpoint.cursor });
        for (const row of rows) {
          if (!row.id || (checkpoint.cursor && row.id <= checkpoint.cursor)) throw new Error('Sitemap cursor did not advance');
          checkpoint.cursor = row.id;
        }
        await storeMembers(tx, table, rows);
        scanned += rows.length;
        if (rows.length < SITEMAP_PAGE_SIZE) {
          checkpoint.phase++;
          checkpoint.cursor = null;
        }
      }
      await save(tx, SITEMAP_CHECKPOINT_KEY, checkpoint);
      return { outcome: 'checkpointed', scanned };
    }

    if (checkpoint.revision !== head) {
      const changes = await tx`SELECT revision::text, dataset, entity_id, previous_entity_id
        FROM catalogue_source.outbox WHERE sitemap_changed AND revision > ${checkpoint.revision}::bigint
        AND revision <= ${head}::bigint ORDER BY revision LIMIT 100`;
      if (!changes.length) throw new Error('Missing sitemap changes');
      for (const table of SITEMAP_TABLES) {
        const ids = [...new Set(changes.filter(row => row.dataset === table)
          .flatMap(row => [row.entity_id, row.previous_entity_id].filter(Boolean)))];
        if (ids.length) await storeMembers(tx, table, await readRows(tx, table, { ids }), ids);
      }
      checkpoint.revision = changes.at(-1).revision;
      await save(tx, SITEMAP_CHECKPOINT_KEY, checkpoint);
      if (checkpoint.revision !== head) return { outcome: 'catching-up', changes: changes.length };
    }

    const rows = await tx`SELECT DISTINCT path FROM catalogue_source.sitemap_members, unnest(paths) AS path
      ORDER BY path LIMIT ${SITEMAP_MAX_PATHS + 1}`;
    const paths = rows.map(row => row.path).sort();
    const snapshot = { version: 2, complete: true, count: paths.length, paths,
      sitemapRevision: head, withdrawalRevision: withdrawal };
    if (!isCompleteSitemapSnapshot(snapshot) || Buffer.byteLength(JSON.stringify(snapshot)) > SITEMAP_MAX_SNAPSHOT_BYTES) {
      throw new Error('Sitemap generation failed completeness checks');
    }
    if (!published) {
      const digest = createHash('sha256').update(paths.join('\n')).digest('hex');
      if (digest !== bootstrapDigest) return { outcome: 'bootstrap-awaiting-inventory-parity', count: paths.length, digest };
    }
    await save(tx, SITEMAP_SNAPSHOT_KEY, snapshot);
    return { outcome: 'published', count: snapshot.count, revision: head };
  });
}
