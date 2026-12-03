import { createHash } from "node:crypto";

const slugPattern = /^[a-z0-9-]{1,100}$/;
const positiveId = value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;

// Discovery may enrich a single provider candidate. The proposal is private
// until the catalogue publisher assigns and accepts a canonical identity.
export async function prepareIdentityEvidence(sql, candidate, record, rawg, steam, checks) {
  const { slug, title, providerId, releaseDate, tba } = candidate;
  const { rawg_id, steam_app_id, igdb_id, release_date } = record;
  if (checks.existing || !slugPattern.test(slug) || record.slug !== slug || !positiveId(providerId) ||
      rawg_id !== providerId || rawg.id !== providerId || rawg.slug !== slug || checks.slugify(title) !== slug ||
      !positiveId(steam_app_id) || steam?.steam_appid !== steam_app_id || steam.type !== "game" ||
      checks.slugify(steam.name ?? "") !== slug || !checks.isPublicRawgContentAllowed(rawg) ||
      !checks.isPublicContentAllowed(record) ||
      (!tba && releaseDate && release_date !== releaseDate)) return null;

  const mappings = [["rawg", String(rawg_id)], ["steam", String(steam_app_id)]];
  if (positiveId(igdb_id)) mappings.push(["igdb", String(igdb_id)]);
  const fresh = await sql.begin("read only", async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const [collision] = await tx`
      SELECT EXISTS(SELECT 1 FROM public.games WHERE slug=${slug} OR rawg_id=${rawg_id}
        OR steam_app_id=${steam_app_id} OR igdb_id=${igdb_id})
      OR EXISTS(SELECT 1 FROM catalogue_mutation.slug_owner WHERE slug=${slug})
      OR EXISTS(SELECT 1 FROM public.game_sources g JOIN
        pg_catalog.jsonb_to_recordset(${tx.json(mappings.map(([provider, id]) => ({ provider, id })))}::jsonb)
        m(provider text, id text) ON m.provider=g.source_name AND m.id=g.source_game_id) AS found
    `;
    return collision?.found === false;
  });
  if (!fresh) return null;

  const body = JSON.stringify({ mappings, record });
  if (Buffer.byteLength(body) > 24_000) return null;
  return { state: "qualified-private-proposal", observedAt: new Date().toISOString(),
    digest: createHash("sha256").update(body).digest("hex"), mappings, record };
}

export function pickNewIdentityCandidate(proposal, prioritySlug, now = Date.now()) {
  if (proposal?.state !== "awaiting-identity-review" || !Array.isArray(proposal.candidates)) return null;
  const observedAt = new Date(proposal.sourceFetchedAt).valueOf();
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 15 * 60_000) return null;
  const eligible = proposal.candidates.filter(candidate => slugPattern.test(candidate.slug) &&
    typeof candidate.title === "string" && candidate.title.length > 0 && candidate.title.length <= 160 &&
    positiveId(candidate.providerId));
  return eligible.find(candidate => candidate.slug === prioritySlug) ?? eligible[0] ?? null;
}
