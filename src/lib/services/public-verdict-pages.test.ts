import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { correctedScoreIds } from '@/lib/utils/reviewed-igdb-identity.mjs';
import { readRankedCards } from './search';

vi.mock('../catalogue-admission', () => ({visibilityExclusions:'09a20379f73f8e1307ff0e32c9bde430d2147a92fd94d64e454a4b8ce759dc40'}));
const excluded=Array.from({length:7},(_,i)=>'a0000000-0000-4000-a000-'+String(300+i).padStart(12,'0'));
const rows = Array.from({length:260}, (_,i) => ({
  id: 'a0000000-0000-4000-a000-' + String(i).padStart(12,'0'),
  slug:'game-' + i, title:'Game ' + i, release_status:'released', release_date:'2021-10-01',
  score:90, verdict_score:90, confidence:0.9, review_count:2000-i, explore_primary_safe:true,
  platforms:i%2 ? ['PC'] : ['Linux'], steam_app_id:i+1, steam_total_count:2000-i,
  cover_image:'https://images.igdb.com/co123.jpg', genres:['Action'], tags:[],
}));
const state = vi.hoisted(() => ({
  change: {} as Record<string,unknown>, batches:[] as number[], failure:false, lag:0,
}));
const rankKeys=vi.hoisted(()=>[] as string[]);
vi.mock('next/cache', () => ({
  unstable_cache: (read:(...args:unknown[])=>unknown, keys:string[]=[]) => {
    if (!keys.includes('public-verdict-ranks-v4')) return read;
    return (...args:unknown[]) => {
      rankKeys.push(JSON.stringify(args));
      return read(...args);
    };
  },
}));
vi.mock('@/lib/supabase/public', () => ({
  getPublicSupabase: () => ({ from: (table:string) => {
    expect(table).toBe('games');
    let ids:string[]|undefined;
    let select = '';
    const query:Record<string,unknown> = {};
    for (const method of ['select','neq','or','gte','filter','not','gt','lte','order','abortSignal','limit'])
      query[method]=()=>query;
    query.select = (columns:string)=>{ select=columns; return query; };
    query.in = (key:string,list:string[])=>{ expect(key).toBe('id'); ids=list; return query; };
    query.then = (resolve:(value:unknown)=>unknown) => {
      if (!ids) {
        const columns = select.split(',').map(field=>field.split(':'));
        expect(columns.map(([,name])=>name)).toEqual(expect.arrayContaining(
          ['id','slug','description','is_adult','review_count','steam_app_id','verdict_score']));
        return resolve({data:rows.map(row=>Object.fromEntries(columns.map(([alias,name])=>
          [alias,row[name as keyof typeof row] ?? null]))),error:null});
      }
      if (ids === correctedScoreIds)
        return resolve({data:[],error:state.failure ? new Error('Review unavailable') : null});
      state.batches.push(ids.length);
      if (state.lag) vi.setSystemTime(Date.now()+state.lag);
      const cards = rows.filter(row=>ids!.includes(row.id)).reverse();
      return resolve({data:cards.map((row,i)=>i===0?{...row,...state.change}:row),error:null});
    };
    return query;
  } }),
}));

beforeEach(()=>{
  vi.stubEnv('VERDICT_DISCOVERY_EXCLUSIONS',excluded.join(','));
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  vi.stubEnv('VERDICT_SUPABASE_RANKS','1');
  state.batches=[]; state.change={}; state.failure=false; state.lag=0;
});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});

it('hydrates the platform subset by identity while preserving global positions and bounded batches',async()=>{
  const page=await readRankedCards('PC',2,40);
  expect(page.total).toBe(125);
  expect(page.games.map(game=>game.rank)).toEqual(Array.from({length:40},(_,i)=>82+2*i));
  expect(state.batches).toEqual([20,20]);
  const last=await readRankedCards('',13,20);
  expect(last.games.map(game=>game.rank)).toEqual(Array.from({length:10},(_,i)=>241+i));
  expect(await readRankedCards('',14,20)).toEqual({games:[],total:250});
  expect(state.batches).toEqual([20,20,10]);
});

it.each([{slug:'different'}, {platforms:['Linux']}, {is_adult:true}])(
  'fails closed if public cards change during hydration %j',async change=>{
    state.change=change;
    await expect(readRankedCards('PC',1,20)).rejects.toThrow('Ranking identity changed');
  });

it('never hydrates a partial ranking after a failed supplement read',async()=>{
  state.failure=true;
  await expect(readRankedCards('',1,20)).rejects.toThrow('Review unavailable');
  expect(state.batches).toEqual([]);
});

it('rejects a multi-batch response that outlives its hydration deadline',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  state.lag=6100;
  await expect(readRankedCards('',1,40)).rejects.toThrow('Ranking changed');
});

it('rejects a changed binding before reading any ranked cards',async()=>{
  vi.stubEnv('VERDICT_DISCOVERY_EXCLUSIONS','');
  await expect(readRankedCards('',1,20)).rejects.toThrow('visibility');
  expect(state.batches).toEqual([]);
});

it('rejects a denied identity even if the upstream filter returns it below the cutoff',async()=>{
  const last=rows.at(-1)!;
  const id=last.id;
  try {
    last.id=excluded[0];
    await expect(readRankedCards('',1,20)).rejects.toThrow('visibility drift');
    expect(state.batches).toEqual([]);
  } finally { last.id=id; }
});

it('retains the verified cache key across midnight and applies the new date on regeneration',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  rankKeys.length=0;
  const game=rows[0];
  const original=game.release_date;
  try {
    game.release_date='2026-12-23';
    vi.setSystemTime(new Date('2026-12-22T23:59:59Z'));
    const before=await readRankedCards('',1,20);
    vi.setSystemTime(new Date('2026-12-23T00:00:01Z'));
    const after=await readRankedCards('',1,20);
    expect(rankKeys).toEqual([JSON.stringify([excluded]),JSON.stringify([excluded])]);
    expect(before.games[0].slug).toBe('game-1');
    expect(after.games[0].slug).toBe('game-0');
  } finally { game.release_date=original; }
});
