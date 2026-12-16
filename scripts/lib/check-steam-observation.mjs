import assert from 'node:assert/strict';
import { applySteamObservations } from './steam-player-batch.mjs';

// Used only by the disposable PostgreSQL maintenance drill. Leave no activity
// behind even when another check fails or the same fixture is reused.
export async function checkSteamObservation(sql, id) {
  const rollback = new Error('finished observation drill');
  const appId = 1987654321;
  const now = '2026-12-13T10:00:00Z';
  await assert.rejects(sql.begin(async tx => {
    await tx`UPDATE public.games SET steam_app_id=${appId}, players_updated_at=NULL WHERE id=${id}`;
    await tx`INSERT INTO public.player_snapshots (game_id, steam_app_id, player_count, recorded_at) VALUES
      (${id}, NULL, 6000, '2026-12-12T10:00:00Z'),
      (${id}, ${appId-1}, 3000, '2026-12-12T10:01:00Z'),
      (${id}, ${appId}, 99, '2026-12-12T09:45:00Z'),
      (${id}, ${appId}, 400, '2026-12-12T12:00:00Z')`;
    const write = (appId, timestamp) => applySteamObservations(tx, [{id, appId, players:199}], timestamp);
    assert.equal((await write(appId-1, now)).length, 0);
    // Simulate a legacy collision before the deferred ownership trigger runs.
    const [rival] = await tx`INSERT INTO public.games (slug,title,steam_app_id)
      VALUES ('ambiguous-steam-drill','Ambiguous Steam drill',${appId}) RETURNING id`;
    assert.equal((await write(appId, now)).length, 0);
    await tx`UPDATE public.games SET steam_app_id=NULL WHERE id=${rival.id}`;
    await tx`INSERT INTO public.game_sources(game_id,source_name,source_game_id)
      VALUES (${rival.id},'steam',${String(appId)})`;
    assert.equal((await write(appId, now)).length, 0);
    await tx`DELETE FROM public.game_sources WHERE game_id=${rival.id} AND source_name='steam'`;
    assert.equal((await write(appId, now)).length, 1);
    assert.equal((await write(appId, now)).length, 0);
    const [row] = await tx`SELECT current_players, momentum FROM public.games WHERE id=${id}`;
    assert.equal(row.current_players, 199);
    assert.ok(Math.abs(row.momentum - 0.6931) < 0.00001);
    const snapshots = await tx`SELECT player_count FROM public.player_snapshots
      WHERE game_id=${id} AND steam_app_id=${appId} AND recorded_at=${now}`;
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].player_count, 199);
    await tx`UPDATE public.games SET steam_app_id=${appId+1} WHERE id=${id}`;
    assert.equal((await write(appId+1, '2026-12-13T10:15:00Z')).length, 1);
    const [remapped] = await tx`SELECT momentum FROM public.games WHERE id=${id}`;
    assert.equal(remapped.momentum, 0);
    throw rollback;
  }), error => error === rollback);
}
