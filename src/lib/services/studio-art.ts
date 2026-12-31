import { getServerSupabase } from '@/lib/supabase/server';
import { visibleCatalogueGame } from '@/lib/catalogue-withdrawal-fallback';
import { isPublicContentAllowed } from '@/lib/utils/public-safety.mjs';
import type {StudioEntry} from './studio-directory';

export async function studioLogos(names:string[]) {
  const logos=new Map<string,string>();
  try {
    const {data}=await getServerSupabase().from('discovery_groups').select('key,payload')
      .in('key',names.map(name=>'studio:'+name.toLowerCase())).abortSignal(AbortSignal.timeout(650));
    for(const row of data??[]) {
      const {logo}=row.payload as {logo?:string};
      if(logo&&/^[a-z0-9]{2,24}$/i.test(logo))logos.set(row.key.slice(7),logo);
    }
  } catch { /* Monograms remain usable when the optional map is unavailable. */ }
  return logos;
}

export async function studioCovers(entries:StudioEntry[]) {
  const slugs=[...new Set(entries.flatMap(entry=>entry.highlights??[]))];
  const art=new Map<string,{title:string;cover_image:string|null;header_image:string|null}>();
  if(!slugs.length)return art;
  try {
    const {data}=await getServerSupabase().from('games')
      .select('slug,title,cover_image,header_image,is_adult,genres,tags').in('slug',slugs)
      .abortSignal(AbortSignal.timeout(850));
    for(const row of data??[]) if(visibleCatalogueGame(row)&&isPublicContentAllowed(row))art.set(row.slug,row);
  } catch { /* The directory is still useful without its illustrations. */ }
  return art;
}
