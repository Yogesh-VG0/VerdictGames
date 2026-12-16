import assert from "node:assert/strict";
import { catalogueRows } from "../database/catalogue-d1.mjs";
import { createSearchSource } from "../database/search-source-index.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

function delta(oldRows, newRows, identity, replace = false) {
  const indexed = rows => {
    const result = new Map(rows.map(row => [identity(row), row]));
    assert.equal(result.size, rows.length, "Duplicate index key in catalogue projection");
    return result;
  };
  const old = indexed(oldRows);
  const next = indexed(newRows);
  const remove = [];
  const put = [];
  const update = [];
  for (const [key, row] of old) {
    const successor = next.get(key);
    if (!successor) remove.push(row);
    else if (migrationDigest(successor) !== migrationDigest(row)) {
      if (replace) { remove.push(row); put.push(successor); }
      else update.push({ before: row, after: successor });
    }
  }
  for (const [key, row] of next) if (!old.has(key)) put.push(row);
  return { remove, update, put };
}

/** Compare against accepted previous physical keys. Text tokens and Browse
 * facets keep their rows when only a game's card evidence changes. */
export function planCatalogueIndexDelta({ previous, games, mobile, expectedProjectionSha256, expectedPriorIndexSha256, buildBrowseOrder,
  discoveryEvidence, chartDay }) {
  const projectionSha256 = migrationDigest({ games, mobile });
  const priorIndexSha256 = migrationDigest(previous);
  assert.equal(projectionSha256, expectedProjectionSha256, "Search and Browse candidate differs from the sealed projection");
  assert.equal(priorIndexSha256, expectedPriorIndexSha256, "Prior physical indexes differ from the accepted generation");
  const priorRanks = previous.catalogue.map(row => [row.game[0], row.game[6]]);
  const previousOrdinals = previous.search.source.map(([ordinal, evidence]) => [JSON.parse(evidence).id, ordinal]);
  const oldCharts = previous.catalogue.flatMap(row => row.facets.filter(([kind]) => kind === 'chart'));
  assert.ok(!oldCharts.length || chartDay, 'Chart-bearing generations require a chart day');
  const catalogue = [...catalogueRows(games, priorRanks, discoveryEvidence, chartDay && { day: chartDay, previous: oldCharts })];
  const search = createSearchSource(games, mobile, previousOrdinals);
  const browse = buildBrowseOrder?.(games, search);
  if (previous.browseOrder !== undefined || browse !== undefined) {
    const aligned = (rows, evidence) => Array.isArray(rows) && rows.length === evidence.length &&
      rows.every(([ordinal, id], index) => ordinal === evidence[index][0] && id === JSON.parse(evidence[index][1]).id);
    assert.ok(aligned(previous.browseOrder, previous.search.source) && aligned(browse, search.source),
      "Browse and Search source ordinals do not describe the same catalogue generation");
  }
  const rows = (side, field) => field === "facets" ? side.flatMap(row => row.facets) : side.map(row => row[field]);
  const first = row => row[0];
  const facetKey = row => JSON.stringify(row.slice(0, 3));
  const changes = {
    game: delta(rows(previous.catalogue, "game"), rows(catalogue, "game"), first),
    legacySearch: delta(rows(previous.catalogue, "search"), rows(catalogue, "search"), first, true),
    browseFacets: delta(rows(previous.catalogue, "facets"), rows(catalogue, "facets"), facetKey),
    evidence: delta(previous.search.source, search.source, first),
    fts: delta(previous.search.texts, search.texts, first, true),
    ...(browse && { browseOrder: delta(previous.browseOrder, browse, first) }),
  };
  const plan = { projectionSha256, priorIndexSha256, catalogue, search, ...(browse && { browseOrder: browse }), changes };
  return { ...plan, planSha256: migrationDigest(plan) };
}
