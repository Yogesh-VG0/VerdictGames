const stateKey = 'steam-panel-collector:v1';
const batchSize = 4;
const requestsPerPanel = 4;
const storageGuard = 295000000;
const stateFootprintAllowance = 128000;
const zeroCursor = '00000000-0000-0000-0000-000000000000';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const steamHosts = new Set(['https://store.steampowered.com','https://api.steampowered.com']);

export function panelSchedule(env,now=Date.now()) {
  if (env.VERDICT_COLLECT_STEAM_PANELS!=='1' || env.GITHUB_ACTIONS!=='true' ||
      env.GITHUB_WORKFLOW_REF!=='Yogesh-VG0/VerdictGames/.github/workflows/discovery.yml@refs/heads/main' ||
      env.GITHUB_REPOSITORY!=='Yogesh-VG0/VerdictGames' || env.GITHUB_REF!=='refs/heads/main' ||
      env.GITHUB_RUN_ATTEMPT!=='1' || !Number.isFinite(now)) return null;
  const today = new Date(now).toISOString().slice(0,10);
  const natural = env.GITHUB_EVENT_NAME==='schedule' && !env.FALLBACK_DAY;
  const fallback = env.GITHUB_EVENT_NAME==='workflow_dispatch' && env.FALLBACK_DAY===today &&
    /^[1-9]\d*$/.test(env.GITHUB_ACTOR_ID??'') &&
    env.GITHUB_ACTOR_ID===env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID;
  return natural||fallback ? today : null;
}

export function enforcePanelTransport(send=fetch) {
  let panel = null;
  let used = 0;
  let busy = false;
  return {
    open(app) {
      if (panel || busy || !Number.isSafeInteger(app) || app<1 || used+requestsPerPanel>batchSize*requestsPerPanel)
        throw Error('No Steam panel transport allowance');
      panel = {app,requests:0};
    },
    close() { panel=null; },
    get attempted(){return used;},
    async fetch(input,init) {
      const url = new URL(input instanceof Request ? input.url : input);
      const app = url.searchParams.get('appids') ?? url.searchParams.get('appid') ?? url.searchParams.get('gameid');
      if (!panel || busy || panel.requests>=requestsPerPanel || used>=batchSize*requestsPerPanel ||
          !steamHosts.has(url.origin) || url.username || url.password || url.hash || app!==String(panel.app) ||
          !['/api/appdetails','/ISteamNews/GetNewsForApp/v2/','/ISteamUserStats/GetSchemaForGame/v2/',
            '/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/'].includes(url.pathname))
        throw Error('Steam panel request denied');
      panel.requests++;
      used++;
      const response = await send(input,{...init,redirect:'manual'});
      if (response.status>=300 && response.status<400) {
        await response.body?.cancel();
        throw Error('Steam panel redirect denied');
      }
      if (response.status===429 || response.status===503) busy=true;
      return response;
    },
  };
}

export async function claimPanelWindow(sql,day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid Steam panel collection date');
  return sql.begin('isolation level serializable',async tx=>{
    await tx`SET LOCAL lock_timeout='150ms'`;
    await tx`SET LOCAL statement_timeout='1000ms'`;
    const [state] = await tx`SELECT payload,pg_database_size(current_database()) AS bytes
      FROM (SELECT 1) s LEFT JOIN public.discovery_groups d ON key=${stateKey}`;
    if (!state || !Number.isSafeInteger(Number(state.bytes)) ||
        Number(state.bytes)+batchSize*stateFootprintAllowance>=storageGuard) return null;
    if (state.payload?.day>=day) return null;
    const prior = state.payload?.cursor ?? zeroCursor;
    if (!uuid.test(prior)) throw Error('Invalid Steam panel cursor');
    await tx`SET LOCAL ROLE anon`;
    const candidates = await tx`SELECT id FROM public.games
      WHERE id>${prior}::uuid AND steam_app_id>0 AND is_adult IS FALSE
        AND is_provisional IS NOT TRUE AND explore_primary_safe IS TRUE
      ORDER BY id LIMIT ${batchSize}`;
    await tx`RESET ROLE`;
    if (candidates.some(r=>!uuid.test(r.id))) throw Error('Invalid Steam panel selection');
    const cursor = candidates.length===batchSize ? candidates.at(-1).id : zeroCursor;
    const payload = JSON.stringify({day,cursor,reserved:batchSize*requestsPerPanel});
    const saved = await tx`INSERT INTO public.discovery_groups(key,payload) VALUES(${stateKey},${payload}::jsonb)
      ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,saved_at=now()
      WHERE discovery_groups.payload->>'day'<${day} RETURNING key`;
    return saved.length===1 ? candidates.map(row=>row.id) : null;
  });
}

export async function collectSteamPanels({sql,publish,transport,day,clock=Date.now}) {
  const ids=await claimPanelWindow(sql,day);
  if (ids===null) return {status:'deferred',reason:'slot-or-storage'};
  const receipt = {status:'verified',selected:ids.length,saved:0,recent:0,held:0,attempted:0};
  const deadline = clock()+110000;
  for (const id of ids) {
    let reserved=false;
    try {
      const result=await publish(sql,id,async (game,app)=>{
        if (reserved || game!==id || clock()>=deadline || new Date(clock()).toISOString().slice(0,10)!==day)
          return null;
        transport.open(app);
        reserved=true;
        return {slot:day,until:deadline,game,app,maxRequests:requestsPerPanel};
      });
      if (result.status==='saved') receipt.saved++;
      else if (result.status==='recent') receipt.recent++;
      else receipt.held++;
    } catch {
      // Keep prior verified information. The cursor moves past a held game
      // this cycle so unavailable listings cannot starve the remaining rows.
      receipt.held++;
    } finally { transport.close(); }
  }
  receipt.attempted=transport.attempted;
  if (receipt.held) receipt.status='partial';
  return receipt;
}
