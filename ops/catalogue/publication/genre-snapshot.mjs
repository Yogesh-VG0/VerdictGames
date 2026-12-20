import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const fields='id rank slug tags score title genres rawg_id platforms confidence created_at cover_image header_image release_date review_count steam_app_id ranking_score verdict_score release_status'.split(' ');
const ordered=games=>[...games].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);

// Preserve the source's time zone and sub-millisecond precision.
function timestamp(value){
  const match=/^(.{19})(\.\d+)?\+00:00$/.exec(value);
  assert.ok(match);
  return new Date(Date.parse(match[1]+'Z')+19800000).toISOString().slice(0,19)+(match[2]??'')+'+05:30';
}

// A compact permutation and one score per identity. Public row details are
// always reconstructed from the checked projection, never supplied by CI.
export function encodeOrders(games,orders){
  assert.ok(games.length>0&&games.length<65536);
  const ids=new Map(ordered(games).map((game,index)=>[game.id,index]));
  assert.equal(ids.size,games.length);
  const scores=new Map(),indexes=[];
  const metadata=orders.map(({rows,...meta})=>{
    assert.equal(rows.length,meta.count);
    for(const {id,ranking_score:score} of rows){
      assert.ok(ids.has(id)&&Number.isFinite(score));
      if(scores.has(id))assert.equal(scores.get(id),score);
      scores.set(id,score);
      indexes.push(ids.get(id));
    }
    return meta;
  });
  const data=Buffer.alloc(indexes.length*2+scores.size*8);
  let offset=0;
  for(const index of indexes)offset=data.writeUInt16LE(index,offset);
  for(const score of scores.values())offset=data.writeDoubleLE(score,offset);
  return gzipSync(JSON.stringify([metadata,data.toString('base64')])).toString('base64');
}

export function decodeOrders(games,encoded,expected){
  assert.ok(typeof encoded==='string'&&encoded.length<=135000);
  const [metadata,body]=JSON.parse(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:160000}));
  const data=Buffer.from(body,'base64'),list=ordered(games),scores=new Map();
  let offset=0,next=0;
  for(const {count} of metadata){
    assert.ok(Number.isSafeInteger(count)&&count>0&&count<=list.length);
    next+=count*2;
  }
  const orders=metadata.map(meta=>{
    const rows=Array.from({length:meta.count},()=>{
      const index=data.readUInt16LE(offset);
      offset+=2;
      const game=list[index];
      assert.ok(game);
      if(!scores.has(index)){
        const score=data.readDoubleLE(next);
        assert.ok(Number.isFinite(score));
        scores.set(index,score);
        next+=8;
      }
      const row=Object.fromEntries(fields.map(key=>[key,game[key]]));
      row.created_at=timestamp(game.created_at);
      row.rank=null;
      row.ranking_score=scores.get(index);
      return row;
    });
    assert.equal(new Set(rows.map(row=>row.id)).size,meta.count);
    return {...meta,rows};
  });
  assert.equal(next,data.length);
  assert.ok(digest(orders)===expected,'Genre snapshot drift');
  return orders;
}
