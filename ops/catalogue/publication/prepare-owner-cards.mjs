import { mapGameRowAt } from '../../../src/lib/db/mappers.ts';
import { isPublicSafeGame } from '../../../src/lib/utils/publicSafety.ts';
import { hasUsableCardImage } from '../../../src/lib/utils/mediaReadiness.ts';
import { passesCuratedListSelection } from '../../../src/lib/utils/curatedLists.ts';
import { getPublicCanonicalGroup } from '../../../src/lib/utils/publicCanonical.ts';
import { getDiscoveryCanonicalTitle } from '../../../src/lib/utils/discovery.ts';
import { rowDigest } from '../edge/owner-evidence.mjs';
import { GAME_CARD_COLUMNS_WITH_DESC } from '../../../src/lib/db/columns.ts';

export async function prepareOwnerCards({generation,issued,expires,certificateExpires,rows}) {
  if(!/^[0-9a-f]{64}$/.test(generation)||![issued,expires,certificateExpires].every(Number.isSafeInteger)||
     expires<=issued||expires-issued>300000||expires>certificateExpires||!rows.length)
    throw Error('Invalid public projection');
  const fields=(GAME_CARD_COLUMNS_WITH_DESC+',hltb_main,rawg_id,igdb_id,franchise').split(',');
  const shapes=[],shapeIds=new Map(),cards=Object.create(null),groups=new Map(),ids=new Set();
  const group=k=>{if(!groups.has(k))groups.set(k,groups.size);return groups.get(k)};
  for(const input of rows) {
    if(input.publicEligible!==true||input.is_adult===true||!input.id||ids.has(input.id))throw Error('Invalid public game');
    ids.add(input.id);
    const row=Object.fromEntries(fields.filter(k=>Object.hasOwn(input,k)).map(k=>[k,input[k]]));
    const safe=isPublicSafeGame(row)&&hasUsableCardImage(row)&&passesCuratedListSelection({is_system_managed:false},row);
    const digest=await rowDigest(row);
    if(!safe){ cards[digest]=[]; continue; }
    const visible=JSON.parse(JSON.stringify(mapGameRowAt(row,issued)));
    const keys=Object.keys(visible),shape=JSON.stringify(keys);
    if(!shapeIds.has(shape)){shapeIds.set(shape,shapes.length);shapes.push(keys)}
    cards[digest]=[group(getDiscoveryCanonicalTitle(row.title)),group(getPublicCanonicalGroup(row)),
      shapeIds.get(shape),JSON.stringify(Object.values(visible))];
  }
  return {generation,issued,expires,shapes,cards};
}
