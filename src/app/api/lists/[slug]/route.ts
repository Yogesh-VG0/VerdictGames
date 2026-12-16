import { NextRequest } from 'next/server';
import { PRIVATE_RESPONSE_HEADERS, jsonOk, jsonPrivateOk, jsonNotFound, jsonError } from '@/lib/api/response';
import { ownsList, loadPublicList, readOwnedList } from '@/lib/services/public-list';
import { getCurrentUser, getAuthSupabase } from '@/lib/supabase/auth';
export const maxDuration = 30;
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const scope=request.nextUrl.searchParams.get('scope')||'public';
  if(!['public','mine'].includes(scope))return jsonError('Invalid collection scope.',400);
  try {
    if(scope==='mine'){
      const db=await getAuthSupabase();
      const user=await getCurrentUser({strict:true},db);
      if(!user)return jsonError('Not authenticated.',401);
      const list=await readOwnedList(db,slug,user.profileId);
      return list?jsonPrivateOk(list):jsonNotFound('List');
    }
    const list = await loadPublicList(slug);
    return list ? jsonOk(list, 200, { cacheControl: 's-maxage=300, stale-while-revalidate=300' }) : jsonNotFound('List');
  } catch (error) {
    const code=error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(error.code)?error.code:'UNKNOWN';
    console.error('[API] List unavailable', {scope,code});
    return jsonError('List data temporarily unavailable', 503);
  }
}

// Check owner access before returning the generic private HTML document.
// The data request must still authenticate independently under RLS.
export async function HEAD(request: NextRequest, context: { params: Promise<{ slug: string }> }) {
  if (request.nextUrl.searchParams.get('scope') !== 'mine') {
    const response=await GET(request,context);
    return new Response(null,{status:response.status,headers:response.headers});
  }
  const reply=(status:number)=>new Response(null,{status,headers:PRIVATE_RESPONSE_HEADERS});
  try {
    const db=await getAuthSupabase();
    const user=await getCurrentUser({strict:true},db);
    if (!user) return reply(404);
    const {slug}=await context.params;
    return reply(await ownsList(db,slug,user.profileId) ? 204 : 404);
  } catch { return reply(503); }
}
