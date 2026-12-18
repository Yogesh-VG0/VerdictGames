import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { migrationDigest as digest } from './reconcile-current-data.mjs';

const target = { id:'c3517735-1a66-4cd6-82bd-5ab6a375a5a4', slug:'wallpaper-engine' };
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requireMatch = ok => assert.ok(ok, 'Missed withdrawal requires the exact expired seven-denial bridge and a fresh bounded window');

// Offline proposal only. Preserve the actual source seal, immutable documents,
// settled command and both certificate deadlines. This cannot renew a renewal.
export function buildMissedWithdrawal(previous, from, until) {
  const { candidate: prior, id } = previous;
  const { active, successor, scopedWithdrawalRecovery: recovery, denied, withdrawal, plan } = prior;
  const manifest = plan?.manifest;
  const proof = manifest?.bridgeDocuments?.servingSourceWithdrawal;
  requireMatch(sha(id) && id === digest(prior) && sha(prior.retireExpiredServing) &&
    !Object.hasOwn(prior,'missedWithdrawal') && prior.kind === 'generation' &&
    !prior.replacement && !prior.servingRollback && prior.source?.kind === 'frozen-projection' &&
    prior.source.complete === true && prior.source.sealedAt <= prior.from &&
    [prior.from, prior.until, from, until, active.expiresAt, successor.expiresAt].every(Number.isSafeInteger) &&
    prior.from < prior.until && prior.until < active.expiresAt && prior.until < from &&
    from < until && until - from <= 60 * 60_000 && until < successor.expiresAt &&
    successor.expiresAt === recovery?.expiresAt && successor.epoch === active.epoch + 2 &&
    recovery.epoch === successor.epoch && !Object.hasOwn(withdrawal,'recoveryUntil') &&
    isDeepStrictEqual(withdrawal.targets,[target]) && denied.length === 7 &&
    new Set(denied).size === 7 && denied.includes(target.id) &&
    manifest?.withdrawalRoutingHandoff?.to === active.routingVersion &&
    proof?.commandId === withdrawal.commandId && proof?.receiptSha256 === withdrawal.receiptSha256 &&
    isDeepStrictEqual(proof?.gameIds,denied) &&
    manifest.tombstonesSha256 === digest([...denied].sort()) &&
    manifest.incumbentWithdrawal?.deniedSha256 === manifest.tombstonesSha256 &&
    manifest.incumbentWithdrawal.targetsSha256 === digest([target]) &&
    plan.generation === digest(manifest) && successor.generation === plan.generation &&
    recovery.generation === digest({...manifest, withdrawalRecoveryOf:successor.generation}));
  return structuredClone({...prior, from, until, retireExpiredServing:id,
    missedWithdrawal:{from:prior.from, until:prior.until, retireExpiredServing:prior.retireExpiredServing}});
}

// Structural check for the detached transition only. Never a substitute for
// opening the predecessor signature, checking live state or the unclaimed CAS.
export function isMissedWithdrawal(candidate) {
  try {
    const { missedWithdrawal: marker, ...body } = candidate;
    if (!marker) return false;
    const previous = { candidate:{...body, from:marker.from, until:marker.until,
      retireExpiredServing:marker.retireExpiredServing}, id:body.retireExpiredServing };
    return isDeepStrictEqual(candidate,buildMissedWithdrawal(previous,body.from,body.until));
  } catch { return false; }
}

// Caller must authenticate both envelopes and require fresh owner authorization
// for this exact body and route proof before the ordinary held signing checks.
export function verifyMissedWithdrawal(previous, next, now, config) {
  requireMatch(Number.isSafeInteger(now) && next.from <= now && now < next.until &&
    isDeepStrictEqual(next,buildMissedWithdrawal(previous,next.from,next.until)) &&
    config?.cloudflareRouting?.signedOrigin === next.active.generation &&
    sha(config.cloudflareRouting.runtimePin) && cloudflareRouteIdentity(config) === next.active.routingVersion);
}
