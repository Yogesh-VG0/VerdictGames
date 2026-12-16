import assert from 'node:assert/strict';

import { storeReleases } from '../../../src/lib/utils/store-release-history.mjs';

const approved = Object.freeze({
  ...Object.fromEntries(storeReleases.filter(item => item.full && item.previous).map(item => [item.slug, item.id])),
  'ghost-of-tsushima': '360a5deb-c2e9-4ba6-8c61-b3c47218109c',
  'halo-combat-evolved': '9833238d-5092-42be-b532-cba720f503af',
  'marvels-spider-man': '2381ae6d-6751-47d3-b7fe-baa7b4f11af5',
  valheim: '1c43ab96-9e09-494d-86d8-50376b90d906',
});

export function reviewedPresentationReceipt(candidate) {
  const refresh = candidate.plan?.manifest?.providerMetadata?.refresh;
  if (refresh?.kind === 'reviewed-presentation' && Object.hasOwn(approved, refresh.slug) && approved[refresh.slug] === refresh.id) {
    return { id: refresh.id, slug: refresh.slug };
  }
  return undefined;
}

export async function nextReviewedPresentation(control, setting, now = Date.now()) {
  if (!setting) return null;
  assert.ok(setting.length <= 450, 'Reviewed presentation queue exceeds its exact input bound');
  const { from, until, slugs } = JSON.parse(setting);
  const start = Date.parse(from);
  const end = Date.parse(until);
  assert.ok(start >= Date.parse('2026-12-11T00:00:00Z') && Number.isFinite(end) && start < end &&
    Array.isArray(slugs) && slugs.length > 0 && slugs.length <= 4 && new Set(slugs).size === slugs.length &&
    slugs.every(slug => typeof slug === 'string' && Object.hasOwn(approved, slug)),
  'Expected a bounded queue of exact reviewed presentations');
  if (now < start || now >= end) return null;

  const approvedTargets = slugs.map(slug => ({ id: approved[slug], slug }));
  const pending = await control.prepare(`SELECT item.value->>'id' AS id, item.value->>'slug' AS slug
    FROM json_each(?) item WHERE NOT EXISTS (
      SELECT 1 FROM hosted_publication_transition t WHERE t.accepted_utc IS NOT NULL
        AND t.receipt->>'$.reviewedPresentation.id' = item.value->>'id'
        AND t.receipt->>'$.reviewedPresentation.slug' = item.value->>'slug'
        AND t.receipt->>'$.workerVersion' = t.target AND t.receipt->>'$.outcome' IN ('accepted', 'reconciled'))
    ORDER BY CAST(item.key AS INTEGER) LIMIT 1`).bind(JSON.stringify(approvedTargets)).first();
  return pending ?? null;
}
