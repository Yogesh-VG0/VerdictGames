// Index only verified public membership. The immutable snapshot is the cache key,
// never the request, a user ID, or a caller-controlled filter combination.
const indexes=new WeakMap()
const fields=new Set(['genre','year','platform','monetization'])
const families=new Map([
 ['PlayStation 5',['playstation 4','playstation 5']],
 ['Xbox Series X|S',['xbox one','xbox series x|s','xbox series s/x']],
 ['Nintendo Switch',['nintendo switch','nintendo switch 2']]
])
const build=index=>{
 const entries=new Map()
 for(const offset of index.browse){
  const seen=new Set()
  for(const [field,value] of index.rows[offset].postings){
   if(!fields.has(field))continue
   const key=field+':'+value
   if(seen.has(key))continue
   seen.add(key)
   let list=entries.get(key)
   if(!list)entries.set(key,list=[])
   list.push(offset)
  }
 }
 return entries
}

/** @returns {number[]} */
export function browseOffsets(index,state){
 const genre=state.genre?.toLowerCase()
 const platform=state.platform==='All'?null:state.platform
 const price=state.monetization==='All'?null:state.monetization.toLowerCase()
 if(!platform&&!genre&&!state.year&&!price)return index.browse
 let entries=indexes.get(index)
 if(!entries){entries=build(index);indexes.set(index,entries)}
 const platforms=platform?(families.get(platform)??[platform.toLowerCase()]):[]
 const terms=[]
 if(genre)terms.push('genre:'+genre)
 if(price)terms.push('monetization:'+price)
 if(state.year)terms.push('year:'+state.year)
 if(platforms.length===1)terms.push('platform:'+platforms[0])
 let candidates=index.browse
 for(const key of terms){
  const list=entries.get(key)
  if(!list)return []
  if(list.length<candidates.length)candidates=list
 }
 if(terms.length===1&&platforms.length<2&&genre!=='adventure')return entries.get(terms[0])
 return candidates.filter(offset=>{
  const tags=index.rows[offset].postings
  const has=(key,value)=>tags.some(([k,v])=>key===k&&String(v)===value)
  return (!platform||tags.some(([k,v])=>k==='platform'&&platforms.includes(String(v)))) &&
   (!genre||(has('genre',genre)&&!(genre==='adventure'&&has('genre','rpg')&&has('genre','strategy')))) &&
   (!state.year||has('year',state.year)) && (!price||has('monetization',price))
 })
}