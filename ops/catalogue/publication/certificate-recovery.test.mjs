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

test('live acknowledgement cannot request certificate activation or self-authorize',()=>{
  const now=Date.parse('2026-12-22T06:00:00Z');
  const candidate={until:now-60000,successor:{expiresAt:now+3600000}};
  const p={mode:'apply',head:'a'.repeat(40),body:'a'.repeat(64),acknowledgeOnly:true,
    reconcileDeployment:'b60c4fe7-055d-4660-830e-79ef5e79cb19',
    route:'2c2ef68d4a5e2d6bfa76cbf5669ab8277c2712a8efb2fbca224715b395b61650',
    from:now,until:now+300000};
  const g={...p,pin:'2247f41f21a9d286443121389e8891e6df254a2e46e9c819aed73440f4e17e5a',
    certificateGrant:Buffer.alloc(64).toString('base64')};
  const opened={candidate,id:migrationDigest(candidate)};
  for(const grant of [g,{...g,resumeCertificate:true},{...g,acknowledgeOnly:false}]){
    assert.throws(()=>bindCertificateGrant(opened,p,grant,now));
    assert.equal(certificateGrant(candidate,now),null);
  }
});

test('binds the identity authenticated by each signature domain and rejects cross-use',async()=>{
  // Isolate fixture keys and synthetic bodies entirely from the production module.
  const {readFileSync}=await import('node:fs');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const now=Date.parse('2026-12-22T03:30:00Z');
  const common={until:now-1,active:{expiresAt:now+600000},successor:{expiresAt:now+600000}};
  const fixtures=[
    ['resumeCertificate','verdictgames.certificate-recovery.v1','bc969adfd3d962faa118022c304f9ae3b7e519414d53c54f485a6ace5ecfbd08',
      '336fcbd0-ba84-40c1-855f-47538eb4ae07','540f3759863e6115eb0ccd47171a4d60f1279f34a1a27507c627db933d08c190',
      '8d1731ed08969b96e2ba6720f4a9e07c65e16c58094a7fd9c85f14852a2b69e6'],
    ['acknowledgeOnly','verdictgames.live-ack.v1','f0beca5becde3278764b6e011158eb006638f6ca53ea76c876e96c2c476138fe',
      'b60c4fe7-055d-4660-830e-79ef5e79cb19','2c2ef68d4a5e2d6bfa76cbf5669ab8277c2712a8efb2fbca224715b395b61650',
      '2247f41f21a9d286443121389e8891e6df254a2e46e9c819aed73440f4e17e5a'],
  ];
  let source=readFileSync(new URL('./certificate-recovery.mjs',import.meta.url),'utf8')
    .replace('./reconcile-current-data.mjs',new URL('./reconcile-current-data.mjs',import.meta.url).href)
    .replace(/MCow[A-Za-z0-9+/]+=*/,publicKey.export({format:'der',type:'spki'}).toString('base64'));
  for(const [purpose,,pin] of fixtures)source=source.replace(pin,migrationDigest({...common,purpose}));
  const isolated=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  for(const [purpose,domain,,deployment,route,pin] of fixtures){
    const candidate={...common,purpose},id=migrationDigest(candidate);
    const p={mode:'apply',head:'b'.repeat(40),body:'d'.repeat(64),[purpose]:true,route,
      reconcileDeployment:deployment,from:now,until:now+300000};
    const msg=JSON.stringify([domain,id,route,deployment,pin,p.head,p.body,p.from,p.until]);
    const g={...p,pin,certificateGrant:sign(null,Buffer.from(msg),privateKey).toString('base64')};
    assert.throws(()=>isolated.bindCertificateGrant({candidate,id:'0'.repeat(64)},p,g,now));
    assert.throws(()=>isolated.bindCertificateGrant({candidate,id},{...p,head:'a'.repeat(40)},g,now));
    assert.throws(()=>bindCertificateGrant({candidate,id},p,g,now));
    assert.equal(isolated.certificateGrant(candidate,now),null);
    isolated.bindCertificateGrant({candidate,id},p,g,now);
    assert.equal(isolated.certificateGrant(candidate,now).acknowledgeOnly,purpose==='acknowledgeOnly');
    assert.throws(()=>isolated.certificateGrant(candidate,p.until));
  }
});
