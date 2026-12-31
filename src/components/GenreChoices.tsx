export function popularGenres(entries: {genres:string[]}[]) {
  const counts=new Map<string,number>();
  for(const {genres} of entries) for(const g of new Set(genres)) counts.set(g,(counts.get(g)??0)+1);
  return [...counts.keys()].sort((a,b)=>counts.get(b)!-counts.get(a)! || a.localeCompare(b));
}

export function GenreChoices({genres,value,choose}:{genres:string[];value:string;choose:(value:string)=>void}) {
  const more=genres.slice(8).sort();
  return <div className="flex flex-wrap gap-1.5" role="group" aria-label="Deal genre">
    {['All',...genres.slice(0,8)].map(g=><button type="button" key={g} onClick={()=>choose(g)} aria-pressed={value===g}
      className="min-h-11 rounded-lg border border-border bg-surface-2 px-2 text-sm aria-pressed:border-accent aria-pressed:text-accent focus-visible:outline-2 focus-visible:outline-accent">{g}</button>)}
    {!!more.length && <select aria-label="More genres" value={more.includes(value)?value:''} onChange={e=>choose(e.target.value)}
      className="min-h-11 min-w-0 max-w-full rounded-lg border border-border bg-surface px-2 text-sm">
      <option disabled value="">More ({more.length})</option>
      {more.map(g=><option key={g}>{g}</option>)}
    </select>}
  </div>;
}
