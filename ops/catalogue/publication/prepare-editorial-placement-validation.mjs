import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { EDITORIAL_GAME_COLUMNS, editorialExclusion } from "../../../src/lib/utils/editorial-eligibility.mjs";

const reviewedLists = new Set([
  "best-single-player-rpgs", "best-horror-games", "best-strategy-builder-games", "sci-fi-epics",
  "critically-acclaimed-2024", "survival-horror-essentials", "best-strategy-games", "best-indie-under-20-hours",
]);
const slug = /^[a-z0-9-]{1,100}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function readAuthoritativePlacementBatch(sql, proposals, providerReceipt, before) {
  assert.match(before ?? "", /^[1-9]\d{0,19}$/, "Supply the reviewed project-local cutoff for the current placement check");
  const placements = preparePlacementValidation(proposals, providerReceipt);
  const ids = [...new Set(placements.map(row => row.id))].sort();
  assert.ok(ids.length > 0 && ids.length <= 40, "Placement read exceeds the exact UUID budget");
  const columns = [...EDITORIAL_GAME_COLUMNS.split(","), "slug", "igdb_id", "is_adult"];
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL statement_timeout = '1200ms'`;
    await tx`SET LOCAL lock_timeout = '200ms'`;
    await tx`SET LOCAL ROLE catalogue_projection_reader`;
    const [source] = await tx`SELECT catalogue_dirty.projection_fenced(${before}::xid8) AS fenced`;
    assert.equal(source?.fenced, true, "Current placement source changed before validation");
    const [{ day, sampledAt }] = await tx`SELECT (now() AT TIME ZONE 'UTC')::date::text AS day,
      now()::text AS "sampledAt"`;
    const rows = await tx`SELECT ${tx(columns)} FROM public.games WHERE id = ANY(${ids}::uuid[]) ORDER BY id`;
    const current = { day, rows };
    return { before, sampledAt, checkedIds: ids.length, returned: rows.length, published: false,
      placements: preparePlacementValidation(proposals, providerReceipt, current) };
  });
}

export function preparePlacementValidation(proposals, receipt, current = null) {
  assert.ok(Array.isArray(proposals) && proposals.length <= 50 && receipt.published === false &&
    Array.isArray(receipt.evidence) && receipt.evidence.length <= 40, "Invalid evidence batch");
  const provider = new Map();
  for (const row of receipt.evidence) {
    assert.ok(slug.test(row.slug) && uuid.test(row.id) && Number.isSafeInteger(row.igdbId) && row.igdbId > 0 &&
      !provider.has(row.slug), "Invalid or duplicate provider identity");
    provider.set(row.slug, row);
  }
  const reviewed = new Set();
  const source = new Map();
  if (current) {
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(current.day) && Array.isArray(current.rows) &&
      current.rows.length <= 40, "Invalid authoritative validation batch");
    for (const row of current.rows) {
      assert.ok(uuid.test(row.id) && !source.has(row.id), "Invalid or duplicate source UUID");
      source.set(row.id, row);
    }
  }
  return proposals.map(({ list, slug: key, igdbId }) => {
    assert.ok(reviewedLists.has(list) && slug.test(key) && !reviewed.has(list + "/" + key), "Unexpected list placement");
    reviewed.add(list + "/" + key);
    const row = provider.get(key);
    assert.equal(row?.igdbId, igdbId, "Provider identity differs from reviewed placement");
    const assessment = { list, slug: key, id: row.id, igdbId, checkedAt: row.checkedAt,
      timeToCredits: row.provider === "igdb" && row.metric === "hastily" &&
        Number.isSafeInteger(row.creditsSeconds) && row.creditsSeconds > 0 ?
        { provider: "igdb", metric: "hastily", seconds: row.creditsSeconds, totalSubmissions: row.totalSubmissions } : null,
      releaseEvidence: row.igdb?.releases ?? [] };
    if (!current) return { ...assessment, state: "awaiting-authoritative-eligibility" };
    const game = source.get(row.id);
    if (!game || game.slug !== key || game.igdb_id !== igdbId) {
      return { ...assessment, state: "identity-mismatch-or-unavailable" };
    }
    // Use current catalogue fields without promoting IGDB time-to-credits
    // into the main-story playtime field or changing the existing rules.
    const rejected = editorialExclusion(list, game, current.day);
    return { ...assessment, state: rejected ? "ineligible" : "eligible", ...(rejected && { reason: rejected }) };
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [proposalsPath, proposalsSha, receiptPath, receiptSha, output, currentPath, currentSha] = process.argv.slice(2);
  assert.ok(output && Boolean(currentPath) === Boolean(currentSha),
    "Supply proposals, provider evidence and their hashes, a new private output, and optionally a verified current batch");
  const verified = (path, expected) => {
    assert.match(expected ?? "", /^[a-f0-9]{64}$/);
    const bytes = readFileSync(path);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, "Input bytes differ from verified receipt");
    return JSON.parse(bytes);
  };
  const proposals = verified(proposalsPath, proposalsSha);
  const providerReceipt = verified(receiptPath, receiptSha);
  const current = currentPath ? verified(currentPath, currentSha) : null;
  const placements = preparePlacementValidation(proposals.placements, providerReceipt, current);
  writeFileSync(output, JSON.stringify({ proposalsSha, receiptSha, currentSha, published: false, placements }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ placements: placements.length, uniqueGames: new Set(placements.map(row => row.id)).size,
    eligible: placements.filter(row => row.state === "eligible").length, currentChecked: Boolean(current) }));
}
