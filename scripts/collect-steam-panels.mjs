import postgres from 'postgres';
import {reviewPaging} from './lib/supabase-host-metrics.mjs';
import {collectSteamPanels,enforcePanelTransport,panelSchedule} from './expansion/panel-collector.mjs';
import {registerPanelSources} from './expansion/panel-runtime.mjs';

async function main() {
  const day=panelSchedule(process.env);
  if (!day) return {status:'deferred',reason:'unqualified-schedule'};
  const {SUPABASE_DB_URL,STEAM_API_KEY,SUPABASE_METRICS_API_KEY}=process.env;
  if (!SUPABASE_DB_URL || !STEAM_API_KEY || !SUPABASE_METRICS_API_KEY)
    return {status:'deferred',reason:'credentials'};
  if (!await reviewPaging(SUPABASE_METRICS_API_KEY))
    return {status:'deferred',reason:'database-pressure'};
  if (panelSchedule(process.env)!==day) return {status:'deferred',reason:'expired-schedule'};
  registerPanelSources();
  const {publishPanel}=await import('./expansion/panel-writer.ts');
  const original=globalThis.fetch;
  const transport=enforcePanelTransport(original);
  const sql=postgres(SUPABASE_DB_URL,{ssl:'require',prepare:false,max:1,connect_timeout:5,
    connection:{statement_timeout:1500,lock_timeout:150,application_name:'verdict-steam-panels'}});
  try {
    globalThis.fetch=transport.fetch;
    return await collectSteamPanels({sql,publish:publishPanel,transport,day});
  } finally {
    globalThis.fetch=original;
    await sql.end({timeout:3});
  }
}

try {
  const receipt=await main();
  console.log(JSON.stringify({operation:'steam-panels',...receipt}));
  if (receipt.status==='partial') console.warn('::warning::Some Steam panel snapshots were held. The previous snapshots are retained.');
} catch {
  console.error('Steam panel collection failed. Previous snapshots are retained.');
  process.exitCode=1;
}
