import { mapGameRowAt } from '../../../src/lib/db/mappers.ts';
import { isPublicSafeGame } from '../../../src/lib/utils/publicSafety.ts';
import { hasUsableCardImage } from '../../../src/lib/utils/mediaReadiness.ts';
import { passesCuratedListSelection } from '../../../src/lib/utils/curatedLists.ts';
import { getPublicCanonicalGroup } from '../../../src/lib/utils/publicCanonical.ts';
import { getDiscoveryCanonicalTitle } from '../../../src/lib/utils/discovery.ts';
import { rowDigest } from '../edge/owner-evidence.mjs';
import { GAME_CARD_COLUMNS_WITH_DESC } from '../../../src/lib/db/columns.ts';

const columns=GAME_CARD_COLUMNS_WITH_DESC+',hltb_main,rawg_id,igdb_id,franchise';
const fields=columns.split(',');

// Run once per verified frozen snapshot, never per renewal or per member.
// The caller owns a read-only transaction on the private snapshot. Compare
// the original export representation, but hash and map only REST precision.
// A changed row is omitted so its next request takes the normal app path.
export async function exactOwnerRows(snapshot, verifiedRows) {
  if (!Array.isArray(verifiedRows) || !verifiedRows.length || verifiedRows.length>20000)
    throw Error('Invalid snapshot size');
  const wanted=new Map();
  for(const row of verifiedRows){
    if(row.publicEligible!==true||row.is_adult===true||!row.id||wanted.has(row.id)||
       fields.some(key=>!Object.hasOwn(row,key)))throw Error('Invalid snapshot member');
    wanted.set(row.id,row);
  }
  const [state]=await snapshot.unsafe(`SELECT current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation`);
  if(state?.ro!=='on'||!['repeatable read','serializable'].includes(state.isolation))
    throw Error('Frozen transaction required');
  await snapshot.unsafe("SET LOCAL TIME ZONE 'UTC'");
  await snapshot.unsafe('SET LOCAL extra_float_digits=0');
  const ids=[...wanted.keys()];
  const confidence=new Map();
  for(const {id,value} of await snapshot.unsafe(
    'SELECT id, confidence::text AS value FROM public.games WHERE id=ANY($1::uuid[]) AND is_adult IS NOT TRUE',[ids])){
    if(!wanted.has(id)||confidence.has(id))throw Error('Unexpected snapshot identity');
    confidence.set(id,value===null?null:Number(value));
  }
  await snapshot.unsafe('SET LOCAL extra_float_digits=1');
  const result=[],seen=new Set();
  for(const {payload} of await snapshot.unsafe(
    `SELECT row_to_json(g)::text AS payload FROM (SELECT ${columns} FROM public.games
      WHERE id=ANY($1::uuid[]) AND is_adult IS NOT TRUE ORDER BY id) g`,[ids])){
    const game=JSON.parse(payload);
    const original=wanted.get(game.id);
    if(!original||seen.has(game.id))throw Error('Unexpected snapshot identity');
    seen.add(game.id);
    if(!confidence.has(game.id)||fields.some(k=>JSON.stringify(original[k])!==
      JSON.stringify(k==='confidence'?confidence.get(game.id):game[k])))continue;
    result.push({...game,publicEligible:true});
  }
  return result;
}

export async function prepareOwnerCards({generation,issued,expires,certificateExpires,rows}) {
  if(!/^[0-9a-f]{64}$/.test(generation)||![issued,expires,certificateExpires].every(Number.isSafeInteger)||
     expires<=issued||expires-issued>300000||expires>certificateExpires||!rows.length)
    throw Error('Invalid public projection');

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
