import {withdrawnCatalogueFallback} from '@/lib/catalogue-withdrawal-fallback';
import Link from 'next/link';
import {getServerSupabase} from '@/lib/supabase/server';
import {Showcases,type Showcase} from './Showcases';
export const revalidate=3600;
export const metadata={title:'Game showcases',alternates:{canonical:'/events'}};
const renderingTime = () => Date.now();
export default async function Events(){
  let items:Showcase[]=[];
  if(process.env.SUPABASE_SERVICE_ROLE_KEY){
    const {data,error}=await getServerSupabase().from('discovery_snapshots').select('payload').eq('kind','events').eq('source_id',0).maybeSingle();
    if(error) throw new Error('Showcases unavailable');
    items=(data?.payload as unknown as {items:Showcase[]})?.items??[];
  }
  items=items.map(item=>({...item,links:item.links?.filter(game=>game.slug===null ? !!game.image : /^[a-z0-9-]+$/.test(game.slug) && !withdrawnCatalogueFallback('/game/'+game.slug))}));
  return <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
    <Link prefetch={false} href="/calendar" className="underline">Release calendar</Link>
    <h1 className="mt-3 text-3xl font-bold tracking-tight">Game showcases</h1>
    <Showcases items={items} now={renderingTime()}/>
    <p className="text-secondary">Showcase information from IGDB.</p>
  </main>;
}
