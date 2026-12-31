import SafeImage from '@/components/ui/SafeImage';

export function StudioLogo({name,logo}:{name:string;logo?:string}){
  const letters=name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0,2).map(s=>s[0]).join('').toUpperCase();
  const mark=<span className="grid h-full w-full place-items-center bg-linear-to-br from-violet-200 to-sky-100 text-lg font-black tracking-tight text-indigo-950">{letters}</span>;
  return <div aria-hidden="true" className="relative size-14 shrink-0 overflow-hidden rounded-xl border border-black/10 bg-zinc-100">
    {logo?<SafeImage src={'https://images.igdb.com/igdb/image/upload/t_logo_med/'+logo+'.png'} alt="" fill
      className="object-contain p-1" sizes="56px" fallback={mark}/> : mark}
  </div>;
}
