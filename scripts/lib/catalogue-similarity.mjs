import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
const norm=s=>s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const omit=new Set('singleplayer steamachievements steamcloud fullcontrollersupport partialcontrollersupport steamtradingcards greatsoundtrack atmospheric indie casual stats steamleaderboards steamworkshop controllersupport exclusive trueexclusive classic masterpiece remoteplay remoteplaytogether familysharing cloudsaves action adventure controller vrsupport captionsavailable includesleveleditor commentaryavailable gamepad achievements steam earlyaccess freetoplay inapppurchases kickstarter crowdfunded moddable beautiful funny game games soundtrack replayvalue goodsoundtrack storyrich'.split(' '));
const aliases=new Map(Object.entries({roguelite:'roguelike',actionroguelike:'roguelike',thirdpersonperspective:'thirdperson',rpg:'roleplaying',roleplayingrpg:'roleplaying',rogue:'roguelike',cooperative:'coop',onlinecoop:'coop',localcoop:'coop'}));
const incidental=/coop|multiplayer|splitscreen|sharedscreen|pvp|pve|crossplatform|online|local|^lan$|gore|violen|blood|nudity|sexual|mature|protagonist|dark$|colorful|cute|comedy|humor|drama|emotional|memes|psychological|cinematic|difficult|remake|sequel|series|benchmark|character|customization|choices|controls|support|music|audio|language|players|adult|female|male|cult|1990|1980|retro|console|playstation|xbox|nintendo|nostalgia|addictive|family|kids|software|quick|multipleendings|choices|stylized|realistic|cartoon|anime|steam/;
const broad=/^(warfare|business|nonfiction|sciencefiction|(first|third)person|2d|3d|openworld|sandbox|exploration|fantasy|scifi|action|horror|darkfantasy|competitive|massivelymultiplayer|combat|survival|crafting|magic|teambased)$/;
const weight=t=>t.startsWith('studio:')?.095:t.startsWith('title:')?.22:t.startsWith("pair:")?.65:incidental.test(t)?.25:broad.test(t)?.52:t==='roleplaying'?.5:1;
const series=t=>norm(t.split(/:| - | (?:[0-9]+|[IVX]+)\b/)[0]);
const identity=t=>norm(t.replace(/\b(II|III|IV|V|VI|VII|VIII|IX|X)$/i,m=>String(['','','II','III','IV','V','VI','VII','VIII','IX','X'].indexOf(m.toUpperCase()))));

export function rankCatalogue(rows,day){
  const targets=rows.filter(g=>!g.is_adult&&!g.is_provisional&&!g.withdrawn&&isPublicContentAllowed(g));
  const released=g=>g.release_date&&g.release_date<=day&&!/^(cancelled|canceled|delisted|withdrawn|upcoming|unreleased|announced|coming soon|tba)$/i.test(g.release_status||'');
  const pool=targets.filter(g=>released(g)&&g.has_cover);
  const features=new Map(),index=new Map(),reverse=new Map(),byProvider=new Map();
  const append=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v)};
  for(const g of targets){
    const f=new Set();
    if(g.developer)f.add('studio:'+norm(g.developer));
    const family=series(g.title);
    if(family.length>=5)f.add('title:'+family);
    for(const tag of [...g.tags??[],...g.genres??[],...g.signal?.themes??[],...g.signal?.perspectives??[]]){
      const key=norm(tag),t=aliases.get(key)??key;
      if(t&&!omit.has(t))f.add(t);
    }
    const genres=(g.genres??[]).map(norm).filter(t=>!omit.has(t)).sort();
    for(const [i,t] of genres.entries())for(const u of genres.slice(i+1))f.add('pair:'+t+'-'+u);
    features.set(g,f);
  }
  for(const g of pool){
    for(const t of features.get(g))append(index,t,g);
    if(g.igdb_id)byProvider.set(g.igdb_id,g);
    for(const id of g.signal?.similar??[])append(reverse,id,g);
  }
  const weights=new Map(),lengths=new Map();
  for(const [t,bucket] of index){
    const w=bucket.length<2?0:Math.log(pool.length/bucket.length)*weight(t);
    weights.set(t,w*w);
  }
  for(const [g,f] of features)lengths.set(g,3+Math.sqrt([...f].reduce((sum,t)=>sum+(weights.get(t)||0),0)));
  function list(g){
    const scores=new Map(), evidence=new Set(), core=new Set(), matched=new Map();
    for(const t of features.get(g)){
      const w=weights.get(t);
      if(!w)continue;
      const strength=weight(t);
      const valid=!incidental.test(t)&&!t.includes(':');
      for(const x of index.get(t)){
        if(strength>.7)core.add(x);
        if(strength>=.48)matched.set(x,(matched.get(x)??0)+1);
        scores.set(x,(scores.get(x)??0)+w);
        if(valid||t.startsWith("pair:"))evidence.add(x);
      }
    }
    const related=new Set(g.signal?.related??[]);
    const recommendations=new Set();
    const neighbors=new Set(g.signal?.similar??[]);
    const add=(x,w)=>{
      if(!x)return;
      const common=x.signal?.similar?.filter(i=>neighbors.has(i)).length??0;
      const overlap=[...features.get(x)].some(t=>features.get(g).has(t)&&weight(t)>=.5&&!['warfare','sciencefiction','fantasy','openworld','thirdperson','firstperson','2d','3d','sandbox'].includes(t));
      const independent=overlap||common>=3&&core.has(x)||x.signal?.similar?.includes(g.igdb_id)&&neighbors.has(x.igdb_id);
      if(!independent&&features.get(g).size>2)return;
      if(!overlap&&!core.has(x)&&features.get(g).size>2&&!(matched.get(x)>0))return;
      recommendations.add(x);
      scores.set(x,(scores.get(x)??0)+(w+Math.min(3,common)*.05)*lengths.get(g)*lengths.get(x));
      evidence.add(x);
    };
    for(const id of g.signal?.similar??[])add(byProvider.get(id),.34);
    for(const x of reverse.get(g.igdb_id)??[])add(x,.24);
    const eligible=[];
    for(const [x,value] of scores){
      if(g===x||!evidence.has(x)||related.has(x.igdb_id))continue;
      const sharedStudio=g.developer&&g.developer===x.developer&&value>1;
      const common=x.signal?.similar?.filter(i=>neighbors.has(i)).length??0;
      const genreMatch=(g.genres??[]).some(t=>x.genres?.includes(t)&&!omit.has(norm(t)));
      const confidence=recommendations.has(x)||core.has(x)||genreMatch||(matched.get(x)??0)>=3?1:.48;
      const score=confidence*value/(lengths.get(g)*lengths.get(x))*(.80+.20*Math.min(1,Math.log10(1+(x.review_count??0))/5))+(sharedStudio?.11:0)+Math.min(4,common)*.025;
      if(score>=.102)eligible.push([x,score]);
    }
    eligible.sort(([a,u],[b,v])=>v-u||a.id.localeCompare(b.id));
    const counts=new Map(),result=[],seen=new Set([identity(g.title)]);
    for(const [x,score] of eligible){
      if(result.length>=4&&score<Math.max(.155,eligible[0][1]*.52))break;
      const key=x.signal?.series?.[0]||series(x.title),title=identity(x.title);
      if(seen.has(title)||(counts.get(key)??0)>=2)continue;
      seen.add(title);counts.set(key,(counts.get(key)??0)+1);
      result.push(x.id);
      if(result.length===12)break;
    }
    return result;
  }
  const lists=new Map(targets.map(g=>[g.id,list(g)]));
  const all=targets.filter(released).sort((a,b)=>(b.review_count??0)-(a.review_count??0));
  const stats=games=>({total:games.length,empty:games.filter(g=>!lists.get(g.id).length).length,short:games.filter(g=>lists.get(g.id).length<4).length});
  return {lists,all:stats(all),top:stats(all.slice(0,500))};
}
