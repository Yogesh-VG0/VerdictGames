export const searchOrder=(a,b)=>(b.verdict_score??-Infinity)-(a.verdict_score??-Infinity)
  || (b.score??0)-(a.score??0) || a.id.localeCompare(b.id);

// Private preparation only. Cards and ordered Explore slices must come from
// the verified public projection of the same snapshot, never raw provider rows.
export function prepareQueryPack({generation, issued, expires, search, explore, groupKeys, rankingTerms}) {
  if (!/^[a-f0-9]{64}$/.test(generation) || !Number.isSafeInteger(issued) ||
      !Number.isSafeInteger(expires) || expires<=issued || expires-issued>300000 ||
      search.length>65535 || !search.length) throw Error('Invalid query snapshot');
  const extraSlugs=[],slugs=new Map();
  // Local integer keys avoid shipping canonical names. A repeated key in
  // either space requires the normal query-dependent representative logic.
  const groups=new Map(), collisions=[], repeated=new Set();
  function group(key) {
    if(!groups.has(key))groups.set(key,groups.size);
    else repeated.add(groups.get(key));
    return groups.get(key);
  }
  const postings=new Map(), ids=new Set(), words=[], offsets=[], records=[], shapes=[], shapeIds=new Map();
  const prepared=[];
  const ordinal=new Map(search.map(x=>x.row.id).sort((a,b)=>a.localeCompare(b)).map((id,i)=>[id,i]));
  let position=0;
  for (const [id,entry] of search.entries()) {
    const {row,card,facets}=entry;
    if(rankingTerms && card) {
      const terms=rankingTerms(row,issued);
      if(terms.length!==4 || !terms.every(Number.isFinite))throw Error('Invalid ranking evidence');
      prepared[id]=[ordinal.get(row.id),terms];
    }
    if (id && searchOrder(search[id-1].row,row)>0) throw Error('Unordered search candidates');
    if(groupKeys){
      const pair=groupKeys(row);
      if(!Array.isArray(pair)||pair.length!==2||pair.some(key=>typeof key!=='string')) throw Error('Invalid grouping');
      collisions.push(group('canonical:'+pair[0]),group('group:'+pair[1]));
    }
    if (!row.id || ids.has(row.id) || !row.title || entry.publicEligible!==true ||
        (card!==null && (row.id!==card.id || !card.slug || row.slug!==card.slug || card.title!==row.title))) throw Error('Invalid public identity');
    if(!row.slug || row.slug.includes('\0') || slugs.has(row.slug)) throw Error('Invalid catalogue slug');
    slugs.set(row.slug,row.id);
    ids.add(row.id);
    const texts=[row.title,row.developer??'',row.publisher??''];
    if (texts.some(x=>typeof x!=='string'||x.includes('\0'))) throw Error('Invalid search field');
    const text=texts.join('\0').toLowerCase()+'\0';
    extraSlugs.push(row.slug);
    words.push(text);
    offsets.push(position);
    position+=text.length;
    for (const facet of new Set(facets)) {
      if (!postings.has(facet)) postings.set(facet,[]);
      postings.get(facet).push(id);
    }
    // Entries must be public before indexing. Some otherwise public games
    // (such as future releases) occupy a query slot but cannot return a card.
    if(card===null){ records.push(null); continue; }
    // Only the ranking inputs are parsed during selection.
    const {title,franchise,developer,publisher,steam_app_id,current_players,verdict_score,
      score,review_count,confidence,release_date,cover_image}=row;
    // Keep repeated strings adjacent within the compression window. Preserve the
    // exact JSON field set, including absent vs explicitly null properties.
    const visible=JSON.parse(JSON.stringify(card));
    const fields=Object.keys(visible);
    const key=JSON.stringify(fields);
    if (!shapeIds.has(key)) { shapeIds.set(key,shapes.length); shapes.push(fields); }
    records.push([JSON.stringify([id,row.id,title,franchise,developer,publisher,steam_app_id,current_players,
      verdict_score,score,review_count,confidence,release_date,cover_image]),shapeIds.get(key),
      JSON.stringify(Object.values(visible))]);
  }
  const scopes=new Map(), details=new Map(), items=[];
  for (const {genre,platform='',sort,definition,rows,count,fetchedAt} of explore) {
    const key=JSON.stringify([genre,platform,sort]);
    if (scopes.has(key) || rows.length!==count || !definition ||
        !Number.isFinite(Date.parse(fetchedAt)) || Date.parse(fetchedAt)>issued ||
        new Set(rows.map(row=>row.catalogueId)).size!==count) throw Error('Incomplete Explore order');
    const order=rows.map(row=>{
      if (!row.catalogueId || slugs.get(row.slug)!==row.catalogueId || !row.name) throw Error('Invalid Explore identity');
      const value=JSON.stringify(row);
      if (!details.has(value)) { details.set(value,items.length); items.push(value); }
      return details.get(value);
    });
    scopes.set(key,{order,definition,fetchedAt});
  }
  // A canonical title and a public group that are both unique across the
  // complete snapshot cannot participate in representative selection.
  const compact=!!(rankingTerms && groupKeys);
  if(compact) {
    for(let i=0;i<records.length;i++) {
      if(records[i] && !repeated.has(collisions[2*i]) && !repeated.has(collisions[2*i+1])) records[i][0]=null;
    }
  }
  return {prepared,compact,generation,issued,expires,slugs:extraSlugs,words:words.join(''),offsets,records,shapes,items,
    scopes:Object.fromEntries(scopes),postings:Object.fromEntries(postings)};
}
