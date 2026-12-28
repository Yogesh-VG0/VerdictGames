import { createHash } from 'node:crypto';
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync } from 'node:zlib';
import type { buildDiscoveryIndex } from './public-discovery-index.mjs';

type Index = ReturnType<typeof buildDiscoveryIndex>;
type Posting = [string, string];
type Ref = number | [number, number];
type Row = [string, string, string, string, number | null, Ref[]];
const maxOutputLength = 16_000_000;
const cacheLimit = 1_500_000;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Keep posting order and chart ranks intact. Store each repeated facet once
// per snapshot, without sharing dictionaries across generations or requests.
export function packSnapshot<T extends Index>({ rows, ...rest }: T) {
  const values: Posting[] = [];
  const dictionary = new Map<string,number>();
  const compact = rows.map(({id,slug,publisher,year,score,postings}) => {
    const refs = postings.map(([kind,value,rank]): Ref => {
      if (typeof kind !== 'string' || typeof value !== 'string' || kind.includes('\0'))
        throw Error('Invalid discovery facet');
      const key = kind + '\0' + value;
      let slot = dictionary.get(key);
      if (slot === undefined) {
        slot = values.push([kind,value]) - 1;
        dictionary.set(key,slot);
      }
      if (rank === undefined) return slot;
      if (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 1)
        throw Error('Invalid discovery rank');
      return [slot,rank];
    });
    return [id,slug,publisher,year,score,refs];
  });
  const bytes = Buffer.from(JSON.stringify({...rest,values,rows:compact}));
  if (bytes.length > maxOutputLength || !rows.length || rows.length > 12000) return null;
  const encoded = brotliCompressSync(bytes, {params:{[constants.BROTLI_PARAM_QUALITY]:4}});
  const packed = 'b1.' + digest(encoded) + '.' + encoded.toString('base64');
  return packed.length <= cacheLimit ? packed : null;
}

export function unpackSnapshot(packed:string) {
  if (!packed || packed.length > cacheLimit) throw Error('Invalid discovery cache size');
  if (packed.startsWith('H4sI')) {
    return JSON.parse(gunzipSync(Buffer.from(packed,'base64'),{maxOutputLength}).toString('utf8'));
  }
  if (!packed.startsWith('b1.') || packed[67] !== '.') throw Error('Unknown discovery format');
  const encoded = Buffer.from(packed.slice(68),'base64');
  if (digest(encoded) !== packed.slice(3,67)) throw Error('Discovery snapshot damaged');
  const bytes = brotliDecompressSync(encoded,{maxOutputLength});
  const {rows,values,...rest} = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(rows) || !rows.length || rows.length > 12000 || !Array.isArray(values) ||
      values.some(v => !Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string'))
    throw Error('Invalid discovery dictionary');
  const expand = (ref: Ref) => {
    const ranked = Array.isArray(ref);
    const slot = ranked ? ref[0] : ref;
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= values.length ||
        (ranked && (ref.length !== 2 || !Number.isSafeInteger(ref[1]) || ref[1] < 1)))
      throw Error('Invalid discovery reference');
    const pair: Posting = values[slot];
    return ranked ? [pair[0],pair[1],ref[1]] : pair;
  };
  return {...rest,rows:rows.map(([id,slug,publisher,year,score,refs]:Row) =>
    ({id,slug,publisher,year,score,postings:refs.map(expand)}))};
}
