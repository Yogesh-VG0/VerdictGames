import type { Game } from '@/lib/types';

export type Relative = {id:number;name:string;year:number|null;kind:string;cover:string|null;slug?:string;date?:string;summary?:string};
export type Panels = { lists?:{title:string;slug:string}[]; similar:Game[]; familyPending?:boolean; family:Relative[] };

export function tabFor(kind:string) {
  if (/\bmods?\b|companion|standalone mod/i.test(kind)) return null;
  if (/bundle/i.test(kind)) return 'Editions';
  if (/update|DLC|expansion|add.on|season|pack/i.test(kind)) return 'DLC and expansions';
  if (/edition|remake|remaster|port|bundle|version|expanded/i.test(kind)) return 'Editions';
  return 'Series';
}
const normalize = (s:string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function distinctSimilar(slug:string, candidates:Game[], family:Relative[]) {
  const slugs=new Set([slug,...family.map(x=>x.slug)]);
  const titles=new Set(family.map(x=>normalize(x.name)));
  const counts=new Map<string,number>();
  return candidates.filter(g=>{
    const title=normalize(g.title);
    const series=normalize(g.franchise || g.title.split(/:| - | (?:[0-9]+|[IVX]+)$/)[0]);
    if(slugs.has(g.slug)||titles.has(title)||(counts.get(series)??0)>=2)return false;
    slugs.add(g.slug);
    titles.add(title);
    counts.set(series,(counts.get(series)??0)+1);
    return true;
  }).slice(0,12);
}
