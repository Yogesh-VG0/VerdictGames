// Keep the public panel Worker free of auth, realtime, functions and storage.
// The only key allowed in this client is a Supabase publishable key.
import {PostgrestClient} from '@supabase/postgrest-js';
import {homepageSignal} from '../../../src/lib/services/homepage-budget.ts';
export const PUBLIC_SUPABASE_FETCH_TIMEOUT_MS=5000;
export function hasPublicSupabaseEnv(){
  return /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL)&&
    /^sb_publishable_[a-zA-Z0-9_-]+$/.test(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}
export function getPublicSupabase(){
  if(!hasPublicSupabaseEnv())throw Error('Missing public database configuration');
  const origin=process.env.NEXT_PUBLIC_SUPABASE_URL;
  return new PostgrestClient(origin+'/rest/v1',{
    retry:false,headers:{'X-Client-Info':'verdict-games-public/1.0',apikey:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY},
    async fetch(input,init){
      const url=new URL(input);
      if(url.origin!==origin||!url.pathname.startsWith('/rest/v1/')||!['GET','HEAD'].includes(init?.method??'GET'))
        throw Error('Public read only');
      const deadline=AbortSignal.timeout(PUBLIC_SUPABASE_FETCH_TIMEOUT_MS);
      const result=await fetch(url.href,{...init,redirect:'manual',signal:homepageSignal(init?.signal?
        AbortSignal.any([deadline,init.signal]):deadline)});
      if(result.status>=300&&result.status<400){
        await result.body?.cancel();
        throw Error('Redirect refused');
      }
      return result;
    }
  });
}
