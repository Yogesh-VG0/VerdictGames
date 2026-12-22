import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {bindCertificateGrant,certificateGrant} from './certificate-recovery.mjs';
import {migrationDigest} from './reconcile-current-data.mjs';

test('a dispatch cannot grant itself a fresh certificate window',()=>{
  const now=Date.parse('2026-12-22T02:20:00Z');
  const c={until:now-60000,active:{expiresAt:now+3600000}};
  const deployment='336fcbd0-ba84-40c1-855f-47538eb4ae07';
  const p={mode:'apply',head:'a'.repeat(40),body:'a'.repeat(64),resumeCertificate:true,
    route:'540f3759863e6115eb0ccd47171a4d60f1279f34a1a27507c627db933d08c190',
    reconcileDeployment:deployment,from:now,until:now+300000};
  const g={...p,pin:'8d1731ed08969b96e2ba6720f4a9e07c65e16c58094a7fd9c85f14852a2b69e6'};
  const id='bc969adfd3d962faa118022c304f9ae3b7e519414d53c54f485a6ace5ecfbd08';
  const {privateKey}=generateKeyPairSync('ed25519');
  const message=JSON.stringify(['verdictgames.certificate-recovery.v1',id,p.route,deployment,g.pin,p.head,p.body,p.from,p.until]);
  g.certificateGrant=sign(null,Buffer.from(message),privateKey).toString('base64');
  for(const candidateId of [id,migrationDigest(c)]) {
    assert.throws(()=>bindCertificateGrant({candidate:c,id:candidateId},p,g,now));
    assert.equal(certificateGrant(c,now),null);
  }
});
