export function checkSurface(surface,records,catalogue,today,params={}){
  const alerts=[];
  if(!Array.isArray(records)||!records.length) return ['empty'];
  const ids=new Set();
  let previous,unrated=0;
  const {genre,platform,developer,sort}=params;
  const future=/upcoming|anticipated|coming.soon|calendar/i.test(surface);
  for(const [i,entry] of records.entries()){
    const item=entry.game??entry;
    const slug=item.gameSlug??item.slug;
    const row=catalogue.get(slug)??{};
    const identity=row.id??item.catalogueId??slug;
    const report=reason=>alerts.push((i+1)+' '+reason);
    if(!identity) report('missing identity');
    if(identity && ids.has(identity)) report('duplicate');
    ids.add(identity);
    const date=row.release_date??item.releaseDate??item.released;
    if(genre && !row.genres?.includes(genre)) report('genre mismatch');
    if(platform && !row.platforms?.includes(platform)) report('platform mismatch');
    if(developer && row.developer!==developer) report('developer mismatch');
    if(/^(closed|cancelled|discontinued|shutdown)$/i.test(row.release_status)) report('closed');
    if(!future && /released|best.?of|hot.?new|deals|free.?to.?play|last.?30|noteworthy/i.test(surface) &&
       (date>today || /^(tba|upcoming)$/i.test(row.release_status))) report('not released');
    if(/coming.?soon/i.test(surface) && (!date || date<=today || item.tba || item.releaseTiming && item.releaseTiming.precision!=='day')) report('no confirmed future date');
    if(/anticipated/i.test(surface) && date && date<=today && !(params.includeEarlyAccess && item.earlyAccess)) report('already released');
    if(/hot.?new/i.test(surface) && (!date || Date.parse(today)-Date.parse(date)>84*86400000)) report('outside 12 weeks');
    const score=item.verdictScore??row.verdict_score;
    if(/noteworthy/i.test(surface)&&i<20&&!score&&++unrated>4) report('unrated quota');
    const value=({rating:score,players:item.currentPlayers,latest:date,earliest:date,title:item.name??row.title,reviews:row.review_count})[sort]??item.rank;
    if(value!=null && previous!=null && (['title','earliest'].includes(sort)||!sort ? value<previous : value>previous)) report('order');
    previous=value;
  }
  return alerts;
}
