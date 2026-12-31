import {titleKey} from '../../src/lib/utils/provider-title.mjs';

// Stable IDs, not positions in a changing chart.
export const heldIntake=[
  [6,343335,'Silver Palace','No supported official store'],
  [20,405451,'Nintendo Switch Sports Resort','Missing developer credit'],
  [36,404715,'Attack on Titan 3','Steam title includes another alias',2916700],
  [41,341542,'Might and Magic The Card Game','Unconfirmed studio and publisher',3918850],
  [44,322703,'Into the Fire','No exact full release date',2988030],
  [46,438679,'YANA: You Are Not Alone','No supported official store'],
  [50,415288,'Quadrillion Carrots','Missing developer credit',5152560],
];

export function isHeld(id,app) {
  return heldIntake.some(([,key,,,steam])=>key===id || (steam && steam===app));
}

function links(game) {
  const ids=new Set();
  for(const site of game.websites??[]){
    try {
      const url=new URL(site.url);
      const app=url.pathname.match(/^\/app\/(\d+)(?:\/|$)/);
      if(url.hostname==='store.steampowered.com' && app)ids.add(Number(app[1]));
    } catch { /* malformed links cannot establish ownership */ }
  }
  for(const row of game.external_games??[]){
    if(row.external_game_source?.name==='Steam')ids.add(Number(row.uid));
  }
  return ids;
}

export function soleApp(pool,id,app) {
  if(!Array.isArray(pool)||!Number.isSafeInteger(app)||app<=0)return false;
  let confirmed=false;
  for(const g of pool){
    const apps=links(g);
    if(g.id===id){
      if(apps.size!==1 || !apps.has(app))return false;
      confirmed=true;
    } else if(apps.has(app)) return false;
  }
  return confirmed;
}

const companyKey=name=>titleKey(name).replace(/(?:^| )(?:s l|s l u|co ltd|co limited|inc|llc|gmbh|limited|ltd|corp|d o o)$/u,'').trim();
export function companyEvidence(game,steam){
  const evidence={};
  let matched=false;
  for(const role of ['developer','publisher']){
    const names=list=>[...new Set(list.filter(x=>typeof x==='string' && x.trim() && x.length<=160))];
    const igdb=names((game.involved_companies??[]).filter(c=>c[role]===true).map(c=>c.company?.name));
    const store=names(Array.isArray(steam[role+'s'])?steam[role+'s']:[]);
    const matches=(a,b)=>Boolean(companyKey(a))&&companyKey(a)===companyKey(b);
    const confirmed=igdb.filter(a=>store.some(b=>matches(a,b)));
    if(confirmed.length)matched=true;
    evidence[role]={confirmed,unmatchedIgdb:igdb.filter(a=>!confirmed.includes(a)),
      unmatchedSteam:store.filter(b=>!igdb.some(a=>matches(a,b)))};
  }
  return {matched,...evidence};
}

export function fullDateAgreement(game,metadata,steamDay,now){
  const date=metadata.release_date;
  const exact=game.release_dates?.some(r=>r.date_format?.format==='YYYYMMDD' &&
    /^full[ _-]release$/i.test(r.status?.name??'') && Number.isFinite(r.date) && Math.floor(r.date/86400)===Date.parse(date)/86400000);
  return exact && steamDay<=now && Math.abs(Date.parse(date)-Number(steamDay))<=86400000;
}