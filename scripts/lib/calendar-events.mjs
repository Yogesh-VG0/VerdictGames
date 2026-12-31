import {createHash} from 'node:crypto';
import {link} from './discovery.mjs';
import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
const key=name=>name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const promo=/\b(?:rog|oled|asus|hardware|giveaways?|demos?|campaign|gpu|sweepstakes|peripherals|laptop)\b/i;
const showcase=/\b(?:showcase|fest(?:ival)?|awards|expo|direct|presentation|convention|conferenc[e]|broadcast|gamescom|state of play|connect|live stream)\b/i;

export function combineEvents(items,calendar) {
  const events=[];
  let merged=0,accepted=0;
  const add=item=>{
    if(promo.test(item.name)||!isPublicContentAllowed({title:item.name,description:item.description}))return;
    const found=events.find(e=>key(e.name)===key(item.name)&&Math.abs(e.start-item.start)<=172800000);
    if(!found){events.push({...item});return;}
    merged++;
    found.logo ||= item.logo;
    found.url ||= item.url;
    if((item.description?.length??0)>(found.description?.length??0)) found.description=item.description;
    if((item.links?.length??0)>(found.links?.length??0))found.links=item.links;
  };
  for(const item of items)add(item);
  for(const row of calendar){
    const name=row.title?.trim(),start=Date.parse(row.releaseDate);
    if(!name||row.tagLabel?.toUpperCase()!=='EVENT'||!showcase.test(name)||!Number.isFinite(start)
      ||promo.test([name,row.ctaLabel,row.url].join(' ')))continue;
    const logo=/^https:\/\/proxy\.gxcorner\.games\/resizer\/assets\//.test(row.cover)?row.cover:undefined;
    accepted++;
    const id=-1-Number.parseInt(createHash('sha256').update(JSON.stringify([key(name),start])).digest('hex').slice(0,12),16);
    add({id,name,start,end:null,logo,url:link(row.url,true)||null,games:[],links:[]});
  }
  return {events,merged,accepted};
}
