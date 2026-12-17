import {isFreshSlot} from '../../ops/maintenance-cron/slots.mjs';

// The existing durable slot claim and shared maintenance lock are mandatory.
// Never expand a manual dispatch or a held publication. The opt-in represents
// reserved provider and publication headroom, not a grant to bypass either.
export function rotationBudget(env,now=Date.now()){
  const slot=env.AUTOMATIC_SLOT;
  if(env.CATALOGUE_BUDGET_JOB!=='re-enrich'||env.CATALOGUE_ROTATION_CAPACITY!=='v1'||
    env.CATALOGUE_ROTATION_CLAIMED!=='true'||env.CATALOGUE_SOURCE_MUTATION_GUARD!=='1'||
    env.CATALOGUE_FOLLOWUP_CRON_ENABLED!=='true'||env.CATALOGUE_SCOPED_PUBLICATION_HOLD!=='false'||
    env.CATALOGUE_PUBLISHER_ENABLED!=='true'||!isFreshSlot(slot,now)||!/T(06|13):47:00\.000Z$/.test(slot))return null;
  return {games:124,rawg:140,steam:260,igdb:100,other:100};
}

// A missed or malformed batch must not count as a successful observation.
// Only accept exact, unique, requested IDs. Missing IDs stay unobserved.
export async function collectRotationEvidence(rows,read){
  const ids=[...new Set(rows.map(row=>Number(row.igdb_id)).filter(id=>Number.isSafeInteger(id)&&id>0))];
  const evidence=new Map();
  for(let i=0;i<ids.length;i+=25){
    const part=ids.slice(i,i+25);
    const games=await read(part);
    if(!Array.isArray(games)||games.length>part.length||new Set(games.map(g=>g?.id)).size!==games.length||
        games.some(g=>!part.includes(g?.id)||typeof g.name!=='string'||!g.name.trim()))
      throw Error('Invalid IGDB metadata cohort');
    for(const game of games)evidence.set(game.id,game);
  }
  return evidence;
}

// A compact pass is an observation of core metadata only. Never let it
// relabel supplemental information or claim a full enrichment.
export function preserveCompactFields(patch) {
  for (const key of ['last_enriched_at','enrichment_sources','play_store_url','steam_url',
    'wikipedia_url','wikipedia_excerpt','screenshots','trailer_url','trailer_thumbnail',
    'website_url','reddit_url','metacritic_url','igdb_url']) delete patch[key];
}

// The durable retry cursor belongs to the same lease as the write. A process
// resuming after another owner took over cannot release or reschedule it.
export async function finishRefresh(sql, id, lease, succeeded, days, compact, checkpoint) {
  return sql.begin(async tx=>{
    const [owned]=await tx`UPDATE public.games SET is_refreshing=false,refresh_started_at=NULL
      WHERE id=${id} AND is_refreshing IS TRUE AND refresh_started_at=${lease}::timestamptz RETURNING id`;
    if(!owned)throw Error('Refresh lease changed before checkpoint');
    await checkpoint(tx,'re-enrich',id,succeeded,days);
    if(succeeded && compact) {
      const [recorded]=await tx`UPDATE public.maintenance_item_due_state SET compact_at=now()
        WHERE game_id=${id} AND job='re-enrich' RETURNING game_id`;
      if(!recorded)throw Error('Missing compact refresh checkpoint');
    }
  });
}
