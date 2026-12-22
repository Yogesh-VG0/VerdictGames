import {verify} from 'node:crypto';
import assert from 'node:assert/strict';
import {migrationDigest} from './reconcile-current-data.mjs';

// Separate certificate-only authorization. Neither the queued body nor
// the original deployment window changes. No permission to move traffic.
const candidateId='bc969adfd3d962faa118022c304f9ae3b7e519414d53c54f485a6ace5ecfbd08';
const route='540f3759863e6115eb0ccd47171a4d60f1279f34a1a27507c627db933d08c190';
const deployment='336fcbd0-ba84-40c1-855f-47538eb4ae07';
const original='8d1731ed08969b96e2ba6720f4a9e07c65e16c58094a7fd9c85f14852a2b69e6';
const publicKey=Buffer.from('MCowBQYDK2VwAyEAt20ZAf1P2BKAzq41j+6WMTPks2YrZU/gtJPfTkQyvh0=','base64');
const permits=new WeakMap();

export function checkCertificateGrant(c,p,g,now){
  // A live certificate needs evidence and acknowledgement only. Separate
  // signature domain and pins prevent reuse as a certificate retry.
  if (p.acknowledgeOnly === true) {
    const id = 'f0beca5becde3278764b6e011158eb006638f6ca53ea76c876e96c2c476138fe';
    assert.ok(p.mode === 'apply' && g.acknowledgeOnly === true &&
      !Object.hasOwn(p,'resumeCertificate') && !Object.hasOwn(g,'resumeCertificate') &&
      p.reconcileDeployment === 'b60c4fe7-055d-4660-830e-79ef5e79cb19' &&
      p.reconcileDeployment === g.reconcileDeployment &&
      p.route === '2c2ef68d4a5e2d6bfa76cbf5669ab8277c2712a8efb2fbca224715b395b61650' &&
      g.pin === '2247f41f21a9d286443121389e8891e6df254a2e46e9c819aed73440f4e17e5a' &&
      migrationDigest(c) === id && /^[a-f0-9]{40}$/.test(p.head) && /^[a-f0-9]{64}$/.test(p.body) &&
      [p.from,p.until,now].every(Number.isSafeInteger) && p.from === g.from && p.until === g.until &&
      c.until < p.from && p.from <= now && now < p.until && p.until-p.from <= 3600000 &&
      p.until <= Date.parse('2026-12-22T13:30:00Z') && p.until < c.successor.expiresAt &&
      typeof g.certificateGrant === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(g.certificateGrant));
    const message = JSON.stringify(['verdictgames.live-ack.v1',id,p.route,p.reconcileDeployment,
      g.pin,p.head,p.body,p.from,p.until]);
    assert.ok(verify(null,Buffer.from(message),{key:publicKey,format:'der',type:'spki'},
      Buffer.from(g.certificateGrant,'base64')));
    return id;
  }
  assert.ok(p.mode==='apply' && p.resumeCertificate===true && g.resumeCertificate===true &&
    p.reconcileDeployment===deployment && g.reconcileDeployment===deployment &&
    p.route===route && g.pin===original && migrationDigest(c)===candidateId &&
    /^[a-f0-9]{40}$/.test(p.head) && /^[a-f0-9]{64}$/.test(p.body) &&
    [p.from,p.until,now].every(Number.isSafeInteger) && p.from===g.from && p.until===g.until &&
    c.until<p.from && p.from<=now && now<p.until && p.until-p.from<=3600000 &&
    p.until<=Date.parse('2026-12-22T07:30:00Z') && p.until<c.active.expiresAt &&
    typeof g.certificateGrant==='string' && /^[A-Za-z0-9+/]{86}==$/.test(g.certificateGrant));
  const message=JSON.stringify(['verdictgames.certificate-recovery.v1',candidateId,route,
    deployment,original,p.head,p.body,p.from,p.until]);
  assert.ok(verify(null,Buffer.from(message),{key:publicKey,format:'der',type:'spki'},
    Buffer.from(g.certificateGrant,'base64')));
  return candidateId;
}

// Only called with the authenticated queue after the protected owner checks.
export function bindCertificateGrant(opened,p,g,now){
  // Both paths verify the body digest and signature against their own fixed pin.
  assert.equal(opened.id,checkCertificateGrant(opened.candidate,p,g,now));
  permits.set(opened.candidate,{from:p.from,until:p.until,deployment:p.reconcileDeployment,
    original:g.pin,route:p.route,acknowledgeOnly:p.acknowledgeOnly===true,id:opened.id});
}
export function certificateGrant(c,now){
  const permit=permits.get(c);
  if(!permit)return null;
  assert.ok(permit.from<=now && now<permit.until && migrationDigest(c)===permit.id);
  return {...permit};
}
