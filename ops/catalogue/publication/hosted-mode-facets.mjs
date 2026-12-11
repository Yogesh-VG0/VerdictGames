import assert from 'node:assert/strict';
import { reviewedSteamDiscoveryModes } from '../../../src/lib/utils/reviewed-discovery-modes.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

const keys = ['co-op', 'multiplayer'];
const activeRelease = `SELECT generation, modes->>'_modeRevision' AS revision FROM browse_release
  WHERE slot=1 AND certificate=? AND observed_at<=? AND expires_at>?
  AND EXISTS (SELECT 1 FROM facet WHERE kind='discovery-ready' AND key='co-op-v1' AND rank=0)
  AND EXISTS (SELECT 1 FROM facet WHERE kind='discovery-ready' AND key='multiplayer-v1' AND rank=0)`;

// Every game/evidence lookup is by primary key. The two inequality probes
// reject shared provider IDs without counting or scanning a provider's range.
const findChanges = `SELECT j.value->>0 AS id,g.rank,j.value->>6 AS mode,j.value->>7 AS desired
  FROM json_each(?) j
  CROSS JOIN game g ON g.id=j.value->>0 AND g.slug=j.value->>1
  CROSS JOIN catalogue_provider_evidence e ON e.game_id=g.id AND e.provider='igdb'
    AND e.provider_id=j.value->>2 AND e.observed_at=j.value->>3
    AND e.fields->'igdb_modes'->>'slug'=g.slug
  WHERE CAST(g.detail->>'igdb_id' AS INTEGER)=j.value->>2
    AND CAST(g.detail->>'steam_app_id' AS INTEGER) IS j.value->>4
    AND CAST(g.detail->>'rawg_id' AS INTEGER) IS j.value->>5
    AND EXISTS (SELECT 1 FROM facet WHERE kind='provider-igdb' AND key=CAST(e.provider_id AS TEXT)
      AND rank=g.rank AND game_id=g.id)
    AND NOT EXISTS (SELECT 1 FROM facet WHERE kind='provider-igdb' AND key=CAST(e.provider_id AS TEXT) AND rank<g.rank)
    AND NOT EXISTS (SELECT 1 FROM facet WHERE kind='provider-igdb' AND key=CAST(e.provider_id AS TEXT) AND rank>g.rank)
    AND EXISTS (SELECT 1 FROM facet WHERE kind='browse' AND key='' AND rank=g.rank AND game_id=g.id)
    AND (EXISTS (SELECT 1 FROM facet WHERE kind='mode' AND key=j.value->>6 AND rank=g.rank AND game_id=g.id)) != j.value->>7`;

export async function publishHostedModeFacets({ db, fence, rows, cohort, reserve, readFence, clock }) {
  const now = clock();
  const present = await db.prepare("SELECT name FROM sqlite_master WHERE name IN ('facet','browse_release')", 96).bind().all();
  if (present.results.length !== 2) return 0;
  const current = await db.prepare(activeRelease, 16).bind(fence.generation, now, now).first();
  if (!current) return 0;
  const targets = new Map(cohort.map(row => [row.id, row]));
  const payload = JSON.stringify(rows.flatMap(row => {
    const target = targets.get(row.id);
    const modes = row.fields.igdb_modes;
    if (!target || row.provider !== 'igdb' || modes?.slug !== target.slug) return [];
    const steam = Number(target.steam_app_id) || null;
    const rawg = Number(target.rawg_id) || null;
    const reviewed = reviewedSteamDiscoveryModes({ id: row.id, slug: target.slug, steam_app_id: steam });
    return keys.map(mode => [row.id, target.slug, row.providerId, row.observedAt, steam, rawg, mode,
      Number(modes.modes.includes(mode) || reviewed.includes(mode))]);
  }));
  const { results: changes } = await db.prepare(findChanges + ' ORDER BY g.rank,mode', 3_600).bind(payload).all();
  if (!changes.length) return 0;
  assert.ok(changes.length <= 320 && changes.every(({ rank, mode, desired }) =>
    Number.isSafeInteger(rank) && rank > 0 && keys.includes(mode) && [0, 1].includes(desired)),
  'Unexpected provider mode index changes');
  const revision = migrationDigest({ ...current, changes });
  const guard = `(SELECT modes->>'_modeRevision' FROM browse_release WHERE slot=1 AND generation=? AND certificate=?)=?`;
  const additions = JSON.stringify(changes.filter(row => row.desired === 1).map(row => [row.mode, row.rank, row.id]));
  const removals = JSON.stringify(changes.filter(row => row.desired === 0).map(row => [row.mode, row.rank, row.id]));
  await reserve('mode-facets-' + revision, changes.length + 1);
  assert.deepEqual(await readFence(), fence, 'Visibility changed before provider mode activation');
  const [bump, remove, add] = await db.batch([
    db.prepare(`UPDATE browse_release SET modes=json_set(modes,'$._modeRevision',?)
      WHERE slot=1 AND generation=? AND certificate=? AND expires_at>? AND modes->>'_modeRevision' IS ?
      AND NOT EXISTS (SELECT value FROM json_each(?) EXCEPT SELECT json_object('id',id,'rank',rank,'mode',mode,'desired',desired)
        FROM (${findChanges}))
      RETURNING generation`, 3_650).bind(revision, current.generation, fence.generation, clock(), current.revision,
      JSON.stringify(changes.map(({ id, rank, mode, desired }) => JSON.stringify({ id, rank, mode, desired }))), payload),
    db.prepare(`DELETE FROM facet WHERE (kind,key,rank) IN (SELECT 'mode',value->>0,value->>1 FROM json_each(?))
      AND ${guard} RETURNING game_id`, 1120).bind(removals, current.generation, fence.generation, revision),
    db.prepare(`INSERT INTO facet(kind,key,rank,game_id)
      SELECT 'mode',value->>0,value->>1,value->>2 FROM json_each(?) WHERE ${guard}
      RETURNING game_id`, 1120).bind(additions, current.generation, fence.generation, revision),
  ]);
  if (!bump.results.length) return 0;
  assert.ok(remove.results.length + add.results.length === changes.length,
    'Provider mode index did not persist the planned membership');
  return changes.length;
}
