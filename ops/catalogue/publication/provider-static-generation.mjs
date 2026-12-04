import assert from "node:assert/strict";
import { migrationDigest } from "./reconcile-current-data.mjs";

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const week = 7 * 24 * 60 * 60 * 1000;

function checkRefresh(refresh, active, now) {
  const { gameId, slug, providerId, before, after, observedAt, slot, evidenceSha256 } = refresh;
  assert.ok(Object.keys(refresh).length === 8 && uuid.test(gameId) && /^[a-z0-9-]{1,100}$/.test(slug) &&
    Number.isSafeInteger(providerId) && providerId > 0 &&
    [before, after].every(value => Number.isSafeInteger(value) && value > 0 && value <= 100) && before !== after &&
    Number.isSafeInteger(observedAt) && observedAt <= now && observedAt >= now - week &&
    slot === Math.floor(observedAt / 3_600_000) && sha.test(evidenceSha256) && sha.test(active.projectionSha256),
  "Invalid canonical IGDB refresh evidence");
}

/** A provider rating can advance while the independently sealed identities,
 * visibility, routing and authoritative score inputs stay unchanged. */
export function planProviderStaticGeneration({ active, refresh, baseline, hashes, state, expiresAt, now = Date.now() }) {
  checkRefresh(refresh, active, now);
  const path = `game/${refresh.slug}.html`;
  assert.ok(state.epoch === active.epoch && state.pending === 0 && !state.denied.includes(refresh.gameId) &&
    Number.isSafeInteger(expiresAt) && expiresAt >= active.expiresAt && expiresAt <= active.expiresAt + week &&
    now < active.expiresAt && migrationDigest(baseline) === active.assetSha256 &&
    baseline["sitemap-catalogue.xml"] === active.sitemapSha256 && sha.test(baseline[path] ?? ""),
  "Provider refresh lacks the accepted immutable catalogue or visibility fence");
  assert.deepEqual(Object.keys(hashes).sort(), Object.keys(baseline).sort(), "Provider refresh changed the asset inventory");
  assert.deepEqual(Object.keys(hashes).filter(name => hashes[name] !== baseline[name]), [path],
    "Provider refresh may change only the selected game document");
  assert.match(hashes[path], sha);
  const receipt = { baseGeneration: active.generation, ...refresh };
  const manifest = { sourceDigest: active.projectionSha256, epoch: state.epoch, expiresAt,
    tombstonesSha256: migrationDigest([...state.denied].sort()),
    artifacts: { d1: migrationDigest(receipt), static: migrationDigest(hashes), vercel: migrationDigest(active.routingVersion) },
    providerRefresh: { receipt, baselineDocumentSha256: baseline[path], documentSha256: hashes[path] } };
  const generation = migrationDigest(manifest);
  return { manifest, generation, manifestSha256: generation, expectedActive: active.generation,
    upload: [path], omitted: [] };
}

export async function verifyProviderStaticReceipt(db, candidate, now = Date.now()) {
  const { active, successor, source, plan, canaries, denied } = candidate;
  const { receipt, baselineDocumentSha256, documentSha256 } = plan.manifest.providerRefresh;
  const { baseGeneration, ...refresh } = receipt;
  checkRefresh(refresh, active, now);
  assert.ok(baseGeneration === active.generation && source.kind === "frozen-projection" && source.complete === true &&
    active.projectionSha256 === successor.projectionSha256 && active.sourceControlsSha256 === successor.sourceControlsSha256 &&
    active.sitemapSha256 === successor.sitemapSha256 && !denied.includes(refresh.gameId) &&
    plan.manifest.artifacts.d1 === migrationDigest(receipt) &&
    plan.manifest.artifacts.vercel === migrationDigest(active.routingVersion) &&
    sha.test(baselineDocumentSha256) && sha.test(documentSha256) && documentSha256 !== baselineDocumentSha256 &&
    canaries.changedDocuments?.[`/game/${refresh.slug}`] === documentSha256,
  "Provider publication differs from the sealed source or its changed document");
  const row = await db.prepare(`SELECT g.slug, g.detail->>'igdb_id' AS mapped_id, g.detail->>'igdb_rating' AS rating,
    g.detail->>'critic_score' AS critic, g.detail->>'rawg_metacritic' AS rawg, g.detail->>'score_source' AS score_source,
    g.detail->'published_igdb' AS published_igdb,
    e.provider_id, e.observed_at, e.fields, s.certificate, s.evidence_sha256
    FROM game AS g JOIN catalogue_provider_evidence AS e ON e.game_id=g.id AND e.provider='igdb'
    JOIN catalogue_provider_slot AS s ON s.slot=? WHERE g.id=?`).bind(refresh.slot, refresh.gameId).first();
  assert.ok(row?.slug === refresh.slug && row.mapped_id === refresh.providerId && row.provider_id === refresh.providerId &&
    [refresh.before, refresh.after].includes(row.rating) && row.critic === row.rating && row.rawg === null &&
    row.score_source === "steam" && row.observed_at === refresh.observedAt &&
    row.certificate === baseGeneration && row.evidence_sha256 === refresh.evidenceSha256 &&
    migrationDigest(JSON.parse(row.fields)) === migrationDigest({ igdb_rating: refresh.after }),
  "The durable provider evidence, canonical mapping or predecessor rating changed");
  const published = row.published_igdb && JSON.parse(row.published_igdb);
  return { receipt, rating: row.rating, published: published?.id === receipt.providerId &&
    published.rating === receipt.after && published.observedAt === receipt.observedAt };
}

export function providerStaticCandidate({ plan, staged, from, until }, current, now = Date.now()) {
  const active = current.active;
  const { manifest, generation, expectedActive, manifestSha256, upload, omitted } = plan;
  const { providerRefresh } = manifest;
  const { slug } = providerRefresh.receipt;
  assert.ok(expectedActive === active.generation && migrationDigest(manifest) === generation && manifestSha256 === generation &&
    generation !== active.generation && manifest.epoch === active.epoch && manifest.sourceDigest === active.projectionSha256 &&
    manifest.tombstonesSha256 === migrationDigest([...current.denied].sort()) && staged.workerVersion !== active.workerVersion &&
    Number.isSafeInteger(from) && Number.isSafeInteger(until) && from <= now && now < until && until - from <= 86_400_000 &&
    from >= current.source.sealedAt && until < active.expiresAt && manifest.expiresAt >= active.expiresAt &&
    manifest.expiresAt <= active.expiresAt + week,
  "Provider candidate does not extend the current certified catalogue");
  assert.deepEqual(upload, [`game/${slug}.html`]);
  assert.deepEqual(omitted, []);
  const successor = { ...active, generation, assetSha256: manifest.artifacts.static, expiresAt: manifest.expiresAt,
    workerVersion: staged.workerVersion, workerContentEtag: staged.workerContentEtag };
  const canaries = { visible: [`/game/${slug}`, ...current.canaries.visible.filter(path => path.startsWith("/developers/"))],
    denied: current.canaries.denied, changedDocuments: { [`/game/${slug}`]: providerRefresh.documentSha256 } };
  return { kind: "generation", plan, active, successor, source: current.source, from, until, denied: current.denied, canaries };
}

export async function applyProviderStaticRating(db, candidate, hold, clock = Date.now) {
  const { receipt, rating, published } = await verifyProviderStaticReceipt(db, candidate, clock());
  if (rating === receipt.after && published) return;
  const batchSha256 = migrationDigest({ purpose: "verified-igdb-rating-and-publication", candidate: candidate.successor.generation });
  const permit = await hold({ batchSha256, writes: 2 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 2 && clock() < Math.min(permit.deadline, candidate.until),
    "Provider rating write is outside its measured budget");
  const updated = await db.prepare(`UPDATE game SET detail=json_set(detail,'$.igdb_rating',?,'$.critic_score',?,
    '$.published_igdb',json_object('id',?,'rating',?,'observedAt',?))
    WHERE id=? AND slug=? AND detail->>'igdb_id'=? AND detail->>'igdb_rating'=? AND detail->>'critic_score'=?
    AND detail->>'rawg_metacritic' IS NULL AND detail->>'score_source'='steam'
    AND EXISTS(SELECT 1 FROM catalogue_provider_evidence WHERE game_id=game.id AND provider='igdb'
      AND provider_id=? AND observed_at=? AND fields->>'igdb_rating'=?) RETURNING id`)
    .bind(receipt.after, receipt.after, receipt.providerId, receipt.after, receipt.observedAt,
      receipt.gameId, receipt.slug, receipt.providerId, rating, rating, receipt.providerId, receipt.observedAt, receipt.after).all();
  assert.ok(updated.meta.rows_written <= 2, "Provider rating exceeded its measured write budget");
  assert.ok((await verifyProviderStaticReceipt(db, candidate, clock())).published,
    "The verified provider rating did not persist");
}

/** Change the IGDB-only critic presentation in the exact accepted Next export.
 * Fail on unfamiliar markup and leave the user's scores and SEO bytes intact. */
export function updateStaticIgdbRating(html, refresh) {
  const { before, after, gameId, slug } = refresh;
  assert.ok(uuid.test(gameId) && /^[a-z0-9-]{1,100}$/.test(slug) &&
    [before, after].every(n => Number.isInteger(n) && n >= 1 && n <= 100) && before !== after &&
    html.includes(gameId) && html.includes(`rel="canonical" href="https://www.verdict.games/game/${slug}"`),
  "Provider update needs the existing IGDB critic layout and canonical identity");
  // GameDetail uses the shared score colors for the headline and different
  // thresholds for the StatBar. Anchor both edits to the labelled critic field.
  const headline = score => score >= 90 ? "great" : score >= 75 ? "good" : score >= 50 ? "mixed" : "bad";
  const bar = score => score >= 80 ? "great" : score >= 65 ? "good" : score >= 45 ? "mixed" : "bad";
  const label = score => `<p class="text-xl font-bold text-score-${headline(score)}">${score}</p><p class="text-[10px] text-tertiary uppercase tracking-wider">IGDB critics`;
  const stats = score => `>Critic Score</span><span class="font-bold tabular-nums text-score-${bar(score)}">${score}</span></div><div class="h-1.5 bg-surface-2 rounded-full overflow-hidden"><div class="h-full rounded-full stat-bar-fill bg-score-${bar(score)}" style="--fill-width:${(score / 100) * 100}%"`;
  const replacements = [
    [label(before), label(after)],
    [`title="IGDB critics: ${before}"`, `title="IGDB critics: ${after}"`],
    [`<span>IGDB critics</span><span>${before}</span>`, `<span>IGDB critics</span><span>${after}</span>`],
    [stats(before), stats(after)],
    ...["igdbRating", "criticScore"].map(key => [
      String.raw`\"${key}\":${before},`, String.raw`\"${key}\":${after},`,
    ]),
  ];
  for (const [old, value] of replacements) {
    const first = html.indexOf(old);
    assert.ok(first >= 0 && first === html.lastIndexOf(old), "Provider update could not match an exact critic field");
    html = html.replace(old, value);
  }
  return html;
}
