import {hasPairAuthority} from './paired-rollout-authority.mjs';
import {checkCertificateGrant} from './certificate-recovery.mjs';
import { bridgeWindow } from './bridge-window.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const check = ok => assert.ok(ok, 'Held withdrawal dispatch differs from its exact authorization');
const sha = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);

export function heldDispatch(env, now = Date.now()) {
  const mode = env.CATALOGUE_PUBLISHER_MODE;
  if (!['queue-scoped-withdrawal', 'apply'].includes(mode) ||
      (env.CATALOGUE_PUBLISHER_ENABLED === 'true' && env.CATALOGUE_SCOPED_PUBLICATION_HOLD !== 'true')) return;
  // Separate automated jobs already require their own exact slot and stage proofs.
  if (!hasPairAuthority(env) && env.GITHUB_WORKFLOW === 'Scheduled maintenance' && mode === 'apply' &&
      env.GITHUB_ACTOR_ID === env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID && !env.CATALOGUE_HELD_BRIDGE) return;
  check(env.CATALOGUE_PUBLISHER_ENABLED === 'false' && env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' &&
    env.GITHUB_REPOSITORY === 'Yogesh-VG0/VerdictGames' && env.GITHUB_REF === 'refs/heads/main' &&
    (hasPairAuthority(env) || env.GITHUB_WORKFLOW === 'Catalogue publication' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.GITHUB_ACTOR_ID === '175027490' && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR) &&
    env.GITHUB_RUN_ATTEMPT === '1' && !env.CATALOGUE_PUBLISHER_PRESENTATION_SLUG &&
    !env.CATALOGUE_PUBLISHER_PORTRAIT_SLUG && !env.CATALOGUE_SERVING_ACTIVATION_PLAN &&
    env.CATALOGUE_HELD_BRIDGE?.length < 512);
  const p = JSON.parse(env.CATALOGUE_HELD_BRIDGE);
  check(p.mode === mode && /^[a-f0-9]{40}$/.test(p.head) && p.head === env.GITHUB_SHA &&
    sha(p.body) && p.body === env.CATALOGUE_PUBLISHER_STAGED_RELEASE &&
    sha(p.route) && p.route === env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256 &&
    Number.isSafeInteger(p.from) && Number.isSafeInteger(p.until) &&
    p.from <= now && now < p.until && p.until - p.from <= 3600000);
  if (mode === 'apply') {
    check(env.CATALOGUE_GATEWAY_ONCE?.length < 512);
    const gateway = JSON.parse(env.CATALOGUE_GATEWAY_ONCE);
    if(Object.hasOwn(p,'resumeCertificate') || Object.hasOwn(gateway,'resumeCertificate')){
      check(!hasPairAuthority(env) && p.resumeCertificate===true && gateway.resumeCertificate===true &&
        typeof p.reconcileDeployment==='string' && p.reconcileDeployment===gateway.reconcileDeployment);
    }
    if (Object.hasOwn(p,'reconcileDeployment') || Object.hasOwn(gateway,'reconcileDeployment')) {
      check(!Object.hasOwn(p,'forward') && !Object.hasOwn(gateway,'kind') &&
        typeof p.reconcileDeployment === 'string' &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.reconcileDeployment) &&
        p.reconcileDeployment === gateway.reconcileDeployment);
    }
    check(sha(gateway.pin) && gateway.from === p.from && gateway.until === p.until);
  } else check(!env.CATALOGUE_GATEWAY_ONCE);
  return p;
}

export function checkHeldBody(env, body, now = Date.now()) {
  const p = heldDispatch(env, now);
  if (!p) return;
  check(typeof body === 'string' && createHash('sha256').update(body).digest('hex') === p.body);
  const c = JSON.parse(body);
  if(p.resumeCertificate)check(c.predecessorPages && c.servingRollback?.previousBridge && c.servingRollback.tableGeneration);
  if(c.servingRollback?.previousBridge){
    if(p.until>c.until)checkCertificateGrant(c,p,JSON.parse(env.CATALOGUE_GATEWAY_ONCE),now);
    check(p.mode==='apply' && !p.forward && c.from<=p.from &&
      sha(c.recoveryPredecessor) && bridgeWindow(c) && c.denied.length===7 &&
      c.plan.manifest.servingSourceWithdrawal && c.plan.manifest.fullCatalogueStage &&
      !c.withdrawal && !c.replacement && !c.scopedWithdrawalRecovery);
    return;
  }
  check(c.from <= p.from && p.until <= c.until && sha(c.retireExpiredServing) &&
    c.plan?.manifest?.withdrawalRoutingHandoff && c.plan.manifest.bridgeDocuments &&
    c.withdrawal?.targets?.length === 1 && c.scopedWithdrawalRecovery);
}
