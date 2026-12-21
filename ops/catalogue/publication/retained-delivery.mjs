import assert from 'node:assert/strict';
import {checkDelivery} from './verified-client-assets.mjs';

// The original publisher samples the smallest JS, CSS and font plus its
// runtime JS alias. A fresh process has no in-memory publisher capability.
// Only this reviewed build and unchanged 482-URL delivery are recoverable.
const inventory=[
  ["/_next/static/38bc41c5-a555-41a2-a179-a5f8ddc1c69a/_ssgManifest.js",76,"653f3e53e89b4f8548ff86c19e92bb3c6b84b6be7485a320b1e00893ed877479"],
  ["/_next/static/css/8a4d529dbcb07abc.css",8399,"1aee82b33bfa4a3c4bc664da30dba3bbdafd8bdd5e4aedd3735122e0c4a5b6ab"],
  ["/_next/static/_vinext_fonts/geist-mono-00e989178794/geist-mono-0638449e.woff2",5892,"d67e4a94ba498635f764ddca7d1ec4271f5642f032eb24b426764480f66f8497"],
  ["/catalogue-runtime/_next/static/38bc41c5-a555-41a2-a179-a5f8ddc1c69a/_ssgManifest.js",76,"653f3e53e89b4f8548ff86c19e92bb3c6b84b6be7485a320b1e00893ed877479"],
];

export async function verifyRetainedDelivery(build,pin,send=fetch){
  assert.equal(build,'a0e048a6d317fdb5612d1c5a0debdd73a7d2d82db1a54a8f38089dac67f00acb');
  assert.equal(pin,'8a44da441ac0d2c4f6839865f6e55eec84804ca79e239613e5b02416f2932a23');
  assert.equal(await checkDelivery({inventory},false,send),4);
}
