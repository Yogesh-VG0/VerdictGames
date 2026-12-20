import assert from 'node:assert/strict';
import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const check=value=>assert.ok(value,'Invalid private pair artifact');
const algorithm='aes-256-gcm';
const max=8*1024*1024;
const context=Buffer.from('verdictgames/paired-preparation/v1');

function secret(value){
  const key=Buffer.from(value,'base64');
  check(key.length===32&&key.toString('base64')===value);
  return key;
}

export function sealPair(result,encoded){
  const key=secret(encoded),iv=randomBytes(12);
  try{
    const cipher=createCipheriv(algorithm,key,iv);
    cipher.setAAD(context);
    const raw=Buffer.from(JSON.stringify(result));
    check(raw.length<=max);
    const sealed=Buffer.concat([iv,cipher.update(gzipSync(raw)),cipher.final(),cipher.getAuthTag()]);
    check(sealed.length<=max);
    return sealed;
  }finally{key.fill(0)}
}

export function openPair(bytes,encoded,expected){
  check(bytes.length>28&&bytes.length<=max);
  const key=secret(encoded);
  try{
    const cipher=createDecipheriv(algorithm,key,bytes.subarray(0,12));
    cipher.setAAD(context);
    cipher.setAuthTag(bytes.subarray(-16));
    const payload=Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]);
    const result=JSON.parse(gunzipSync(payload,{maxOutputLength:max}));
    check(digest(result)===expected);
    return result;
  }finally{key.fill(0)}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [file,expected,out]=process.argv.slice(2);
  const result=openPair(readFileSync(file),process.env.CATALOGUE_PAIR_STORAGE_KEY,expected);
  writeFileSync(out,JSON.stringify(result),{mode:0o600,flag:'wx'});
}
