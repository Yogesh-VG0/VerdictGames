import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import postgres from 'postgres';

export async function checkProviderClaims(address) {
  assert.equal(new URL(address).hostname, '127.0.0.1');
  const sql = postgres(address, { max: 2 });
  const prefix = 'claim-' + randomUUID();
  const id = randomInt(1000000000, 1850000000);
  const names = [prefix + '-a', prefix + '-b'];
  try {
    // Both clients have written a different game before either can commit.
    let arrived = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    const timer = setTimeout(release, 5000);
    const outcomes = await Promise.allSettled(names.map((name, i) => sql.begin(async tx => {
      await tx`INSERT INTO public.games(slug,title,rawg_id,steam_app_id)
        VALUES(${name},'Local provider claim',${id+i},${id})`;
      if (++arrived === 2) release();
      await barrier;
    })));
    clearTimeout(timer);
    assert.equal(arrived, 2);
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find(r => r.status === 'rejected').reason.code, '23514');
    const [winner] = await sql`SELECT id,slug,rawg_id FROM public.games WHERE slug IN ${sql(names)}`;
    const loser = names.find(name => name !== winner.slug);
    assert.equal((await sql`SELECT * FROM public.game_sources WHERE game_id=${winner.id}`).length, 2);
    assert.equal((await sql`SELECT * FROM public.game_sources WHERE source_name='rawg'
      AND source_game_id=${String(id+names.indexOf(loser))}`).length, 0);
    await sql`UPDATE public.games SET rawg_id=${winner.rawg_id}, steam_app_id=${id} WHERE id=${winner.id}`;
    await sql`INSERT INTO public.game_sources(game_id,source_name,source_game_id)
      VALUES(${winner.id},'igdb',${String(id)})`;
    await assert.rejects(sql`INSERT INTO public.games(slug,title,igdb_id)
      VALUES(${loser},'Mapping collision',${id})`, { code:'23514' });
    await sql`INSERT INTO public.games(slug,title,igdb_id) VALUES(${loser},'Retry',${id+1})`;
    await assert.rejects(sql`UPDATE public.games SET title='Should roll back',rawg_id=${winner.rawg_id}
      WHERE slug=${loser}`, { code:'23514' });
    assert.equal((await sql`SELECT title FROM public.games WHERE slug=${loser}`)[0].title, 'Retry');
    console.log('PASS simultaneous claims, rollback, mapping collision and safe retry');
  } finally {
    await sql`DELETE FROM public.games WHERE slug IN ${sql(names)}`;
    await sql.end();
  }
}
