import assert from "node:assert/strict";
import { projectCurrentPublicGame, currentPublicGameColumns } from "../database/public-catalogue-projection.mjs";
import { createDirtyCatalogueReader, readDirtyCataloguePage } from "./catalogue-dirty-reader.mjs";

async function readDependents(tx, games) {
  const visible = games.map(game => game.id);
  if (!visible.length) return { players: [], mobile: [] };
  const players = await tx`SELECT game_id, player_count, recorded_at::text
    FROM public.player_snapshots WHERE game_id IN ${tx(visible)}
    ORDER BY game_id, recorded_at, player_count LIMIT 2001`;
  assert.ok(players.length <= 2000, "Projection observation budget exceeded");
  const mobile = await tx`SELECT DISTINCT game_id, store, true AS is_verified
    FROM public.mobile_store_listings WHERE game_id IN ${tx(visible)} AND is_verified
    ORDER BY game_id, store LIMIT 201`;
  assert.ok(mobile.length <= 200, "Projection verified store budget exceeded");
  return { players, mobile };
}

export function validSourceBinding(value) {
  return value && Object.keys(value).length === 2 && /^[a-z0-9]{20}$/.test(value.projectRef ?? "") &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.authority ?? "");
}

/** Check the authority and fenced dirty-key index in the same source snapshot. */
export async function verifyDirtyPublicationSource(sql, before, binding) {
  assert.ok(/^[1-9]\d{0,19}$/.test(before ?? ""), "Invalid dirty publication cutoff");
  assert.ok(binding === undefined || validSourceBinding(binding), "Invalid publication source authority");
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL transaction_timeout = '4500ms'`;
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const [row] = binding ? await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AND
      catalogue_dirty.matches_source_authority(${binding.projectRef}::text, ${binding.authority}::uuid) AS fenced`
      : await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AS fenced`;
    return row?.fenced === true;
  });
}

/** Resume a fixed window only while a fresh source snapshot can still represent it. */
export async function readDirtyPublicProjectionPage(sql, { start, before: pinned, cursor = null }) {
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL timezone = 'UTC'`;
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const reader = createDirtyCatalogueReader(tx);
    const before = pinned ?? await reader.settledBefore();
    assert.ok(typeof start === "string" && /^\d{1,20}$/.test(start) && BigInt(start) <= BigInt(before),
      "Invalid source checkpoint");
    if (before === start) return null;
    const [{ fenced }] = await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AS fenced`;
    if (!fenced) return null;
    const page = await readDirtyCataloguePage(reader, { start, before, cursor });
    const ids = page.gameIds;
    const checkpoint = { start, before, cursor: page.cursor, complete: page.complete, ids };
    if (!ids.length) return { ...checkpoint, games: [], players: [], mobile: [] };
    const rows = await tx`SELECT to_jsonb(public_row) AS game FROM (
      SELECT ${tx(currentPublicGameColumns)} FROM public.games WHERE id IN ${tx(ids)} ORDER BY id
    ) AS public_row`;
    const games = rows.map(row => projectCurrentPublicGame(row.game)).filter(Boolean);
    return { ...checkpoint, games, ...await readDependents(tx, games) };
  });
}

/** Read one current UUID page only after source capture and the approved writer fence exist. */
export async function readInitialPublicProjectionPage(sql, { before, after = null, limit = 100, sourceBinding, pilot = false }) {
  assert.match(before ?? "", /^[1-9]\d{0,19}$/, "Require a reviewed initial source cutoff");
  assert.ok(after === null || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(after), "Invalid source UUID cursor");
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 100, "Invalid bootstrap page size");
  assert.ok(sourceBinding === undefined || validSourceBinding(sourceBinding), "Invalid initial source authority");
  return sql.begin("isolation level repeatable read read only", async tx => {
    if (pilot) await tx`SET LOCAL transaction_timeout = '4500ms'`;
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL timezone = 'UTC'`;
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const [fence] = sourceBinding ? await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AND
      catalogue_dirty.matches_source_authority(${sourceBinding.projectRef}::text, ${sourceBinding.authority}::uuid) AS fenced`
      : await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AS fenced`;
    if (fence?.fenced !== true) return null;
    const cursor = after === null ? tx`` : tx`WHERE id > ${after}::uuid`;
    const rows = await tx`SELECT to_jsonb(public_row) AS game FROM (
      SELECT ${tx(currentPublicGameColumns)} FROM public.games ${cursor} ORDER BY id LIMIT ${limit}
    ) AS public_row`;
    const games = rows.map(row => projectCurrentPublicGame(row.game)).filter(Boolean);
    return { before, after, cursor: rows.at(-1)?.game.id ?? after, complete: rows.length < limit,
      games, ...await readDependents(tx, games) };
  });
}

export async function readDirtyPublicProjection(sql, start) {
  const first = await readDirtyPublicProjectionPage(sql, { start });
  if (!first || first.complete) return first;
  const tail = await readDirtyPublicProjectionPage(sql, first);
  return tail?.complete && !tail.ids.length ? first : null;
}

/** A rolling bootstrap stages candidates only. A complete settled dirty replay closes the generation. */
export async function readCampaignProjectionPage(sql, { phase, start, cutoff, cursor, sourceBinding, limit = 25 }) {
  assert.ok(validSourceBinding(sourceBinding) && ["scan", "repair"].includes(phase) && [25, 50, 100].includes(limit) &&
    /^[1-9]\d{0,19}$/.test(start), 'Invalid campaign source');
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL transaction_timeout = '4500ms'`;
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL timezone = 'UTC'`;
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const [source] = await tx`SELECT catalogue_dirty.settled_before()::text AS settled,
      catalogue_dirty.matches_source_authority(${sourceBinding.projectRef}::text, ${sourceBinding.authority}::uuid) AS matched`;
    assert.ok(source?.matched === true && BigInt(source.settled) >= BigInt(start), 'Campaign source authority or cutoff changed');
    if (phase === "scan") {
      const after = cursor === null ? tx`` : tx`WHERE id > ${cursor}::uuid`;
      const rows = await tx`SELECT to_jsonb(public_row) AS game FROM (
        SELECT ${tx(currentPublicGameColumns)} FROM public.games ${after} ORDER BY id LIMIT ${limit}
      ) AS public_row`;
      const games = rows.map(row => projectCurrentPublicGame(row.game)).filter(Boolean);
      return { phase, start, cursor: rows.at(-1)?.game.id ?? cursor, complete: rows.length < limit,
        ids: rows.map(row => row.game.id), games, ...await readDependents(tx, games) };
    }
    const before = cutoff ?? source.settled;
    if (before === start) return null;
    const keyPage = await readDirtyCataloguePage(createDirtyCatalogueReader(tx), { start, before, cursor, limit });
    const ids = keyPage.gameIds;
    const rows = ids.length ? await tx`SELECT to_jsonb(public_row) AS game FROM (
      SELECT ${tx(currentPublicGameColumns)} FROM public.games WHERE id IN ${tx(ids)} ORDER BY id
    ) AS public_row` : [];
    const games = rows.map(row => projectCurrentPublicGame(row.game)).filter(Boolean);
    const dependents = await readDependents(tx, games);
    let sourceHead = null;
    if (keyPage.complete) {
      const [closing] = await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AS fenced,
        catalogue_source.read_publication_head()::text AS head`;
      if (closing?.fenced === true) sourceHead = closing.head;
    }
    return { phase, start, before, cursor: keyPage.cursor, complete: keyPage.complete, sourceHead,
      ids, games, ...dependents };
  });
}
