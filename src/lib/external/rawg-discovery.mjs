// Keep provider snapshots compact. Never retain provider next URLs (API keys),
// HTML descriptions, store payloads or hundreds of unused screenshot fields.
export function compactRawgGame(row) {
  const terms = list => (list || []).slice(0,100).map(value => ({name:value.name,slug:value.slug}));
  return {id:row.id,name:row.name,slug:row.slug,released:row.released,tba:Boolean(row.tba),
    background_image:row.background_image || null,rating:row.rating,ratings_count:row.ratings_count,
    metacritic:row.metacritic ?? null,added:row.added,added_by_status:row.added_by_status || {},
    platforms:(row.platforms || []).map(value=>({platform:{name:value.platform.name}})),
    genres:terms(row.genres),tags:terms(row.tags),esrb_rating:row.esrb_rating || null};
}

/** A finite provider cohort, collected before local filtering/pagination.
 * Reject incomplete reads: a failed later page must not masquerade as a full
 * ranking or replace the last verified snapshot. */
export async function collectRawgPages(readPage, limit = 250) {
  const first=await readPage(1);
  if(!Number.isSafeInteger(first?.count)||first.count<0||!Array.isArray(first.results))throw new Error('Invalid discovery page');
  // A complete cohort is required by every publisher and public reader.
  // Don't spend the remainder of the shared slot on an unusable result.
  if(first.count>limit)return {results:[],count:first.count,complete:false};
  const pages=Math.ceil(first.count/40);
  const seen=new Set();
  const results=[];
  function append(batch,page) {
    if(!Array.isArray(batch?.results)||batch.count!==first.count
      ||batch.results.length!==Math.min(40,first.count-(page-1)*40))throw new Error('Incomplete discovery ranking');
    for(const row of batch.results) {
      if(!Number.isSafeInteger(row?.id)||row.id<=0||typeof row.name!=='string'||typeof row.slug!=='string')throw new Error('Invalid discovery record');
      if(seen.has(row.id))throw new Error('Unstable discovery pagination');
      seen.add(row.id);
      results.push(compactRawgGame(row));
    }
  }
  append(first,1);
  // Validate each pair in provider order before requesting another pair.
  for(let page=2;page<=pages;page+=2) {
    const pair=await Promise.all(Array.from({length:Math.min(2,pages-page+1)},(_,offset)=>readPage(page+offset)));
    pair.forEach((batch,offset)=>append(batch,page+offset));
  }
  return {results,count:first.count,complete:results.length===first.count};
}
