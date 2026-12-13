import assert from 'node:assert/strict';
import { migrationDigest } from './reconcile-current-data.mjs';

const eventTable = 'hosted_publication_transition_event';
export const publicationTransitionEventSchema = `CREATE TABLE IF NOT EXISTS ${eventTable} (
  predecessor TEXT NOT NULL, claim_utc TEXT NOT NULL, target TEXT NOT NULL, candidate_sha256 TEXT NOT NULL,
  event TEXT NOT NULL CHECK(event IN ('claimed','promotion-intent','activation-intent','rollback-intent','recovered')),
  observed_utc TEXT NOT NULL, proof TEXT,
  PRIMARY KEY (predecessor,claim_utc,event)
) WITHOUT ROWID`;

export async function publicationEventsAvailable(db) {
  return Boolean(await db.prepare('SELECT name FROM sqlite_master WHERE type=\'table\' AND name=?').bind(eventTable).first());
}

// Holds are charged independently even if their response is lost. Journal
// retries may reserve a new minute only because all these writes are CAS or
// idempotent. The provider mutation still needs its unique durable intent.
export function publicationJournalWriteKey(scope, now) {
  return migrationDigest({ ...scope, minute: Math.floor(now / 60_000) });
}

// The queue and transition head both exclude an outstanding claim. Its exact
// recovery receipt unlocks a later compare-and-set without losing the audit.
export function unrecoveredPublicationClaim(available) {
  return `SELECT 1 FROM hosted_publication_transition h WHERE h.predecessor=? AND
    (h.accepted_utc IS NOT NULL OR ${available ? `NOT EXISTS (
       SELECT 1 FROM ${eventTable} e WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc
        AND e.target=h.target AND e.candidate_sha256=h.candidate_sha256 AND e.event='recovered')` : '1=1'})`;
}

export function transitionJournal(db, hold, clock) {
  const stmt = (sql, ...args) => db.prepare(sql).bind(...args);
  const iso = () => new Date(clock()).toISOString();
  const events = (name, withProof = false) => `EXISTS (SELECT 1 FROM ${eventTable} e
    WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.target=h.target
      AND e.candidate_sha256=h.candidate_sha256 AND e.event='${name}'${withProof ? ' AND e.proof IS NOT NULL' : ''})`;
  async function read(previous) {
    return stmt(`SELECT h.*, ${events('claimed')} AS managed,
      ${events('promotion-intent')} AS intent, ${events('rollback-intent')} AS rollback_intent,
      ${events('activation-intent')} AS activation_intent,
      ${events('activation-intent', true)} AS activation_retried,
      ${events('recovered')} AS recovered
      FROM hosted_publication_transition h WHERE h.predecessor=?`, previous).first();
  }
  function event(previous, claimedAt, name, proof = null) {
    const conflicting = name === 'activation-intent' ? 'rollback-intent' : name === 'rollback-intent' ? 'activation-intent' : null;
    return stmt(`INSERT INTO ${eventTable}(predecessor,claim_utc,target,candidate_sha256,event,observed_utc,proof)
      SELECT h.predecessor,h.claim_utc,h.target,h.candidate_sha256,?,?,? FROM hosted_publication_transition h
      WHERE h.predecessor=? AND h.claim_utc=? AND h.accepted_utc IS NULL AND NOT ${events('recovered')}
        ${conflicting ? 'AND NOT ' + events(conflicting) : ''}
      ON CONFLICT(predecessor,claim_utc,event) DO NOTHING RETURNING event`, name, iso(), proof, previous, claimedAt);
  }
  async function permit(batchSha256, writes) {
    const result = await hold({ batchSha256, writes });
    return result?.batchSha256 === batchSha256 && result.rows === writes && clock() < result.deadline ? result : null;
  }
  return {
    read,
    async claim(previous, target, id, writes, prior) {
      const claimAt = iso();
      if (prior && (!prior.recovered || prior.accepted_utc || claimAt <= prior.claim_utc)) return null;
      const batchSha256 = publicationJournalWriteKey({ purpose: 'publication-claim-v2', previous, target, id,
        prior: prior?.claim_utc ?? null }, clock());
      const budget = await permit(batchSha256, writes);
      if (!budget) return null;
      const results = await db.batch([stmt(`INSERT INTO hosted_publication_transition(predecessor,target,candidate_sha256,claim_utc)
        SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM hosted_publication_candidate WHERE slot=1 AND candidate_sha256=?)
        AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=? AND ? IS NULL)
        AND (SELECT COUNT(*) FROM ${eventTable} WHERE predecessor=? AND target=? AND event='recovered') < 2
        ON CONFLICT(predecessor) DO UPDATE SET target=excluded.target,candidate_sha256=excluded.candidate_sha256,claim_utc=excluded.claim_utc
        WHERE hosted_publication_transition.claim_utc=? AND NOT EXISTS (${unrecoveredPublicationClaim(true)})
        RETURNING predecessor`, previous, target, id, claimAt, id, previous, prior?.claim_utc ?? null,
      previous, target, prior?.claim_utc ?? null, previous), event(previous, claimAt, 'claimed')]);
      return results[0].results[0]?.predecessor === previous && results[1].results[0]?.event === 'claimed'
        ? { ...budget, claimAt } : null;
    },
    async intent(previous, budget, operation = 'promotion-intent') {
      assert.ok(clock() < budget.deadline, 'Publication promotion permit expired');
      assert.equal((await event(previous, budget.claimAt, operation).first())?.event, operation,
        'Exact claim changed before recording deployment intent');
    },
    async reserveRollback(previous, claim, writes = 1) {
      const key = publicationJournalWriteKey({ purpose: 'publication-interrupted-rollback', previous, claimAt: claim.claim_utc, writes }, clock());
      const budget = await permit(key, writes);
      assert.ok(budget, 'Interrupted publication rollback is outside its write budget');
      return { ...budget, claimAt: claim.claim_utc };
    },
    async reserveWithdrawalActivation(previous, claim) {
      const key = publicationJournalWriteKey({ purpose: 'withdrawal-interrupted-activation', previous,
        claimAt: claim.claim_utc, candidate: claim.candidate_sha256, retry: Boolean(claim.activation_intent) }, clock());
      const budget = await permit(key, 8);
      assert.ok(budget, 'Interrupted withdrawal activation is outside its write budget');
      return { ...budget, claimAt: claim.claim_utc };
    },
    async retryWithdrawalActivation(previous, claim, budget) {
      assert.ok(clock() < budget.deadline, 'Withdrawal activation retry permit expired');
      // The first intent already exists. Record one retry against that exact
      // row before replaying the idempotent certificate compare-and-set.
      const result = await stmt(`UPDATE ${eventTable} SET proof=?
        WHERE predecessor=? AND claim_utc=? AND target=? AND candidate_sha256=?
          AND event='activation-intent' AND proof IS NULL
          AND EXISTS (SELECT 1 FROM hosted_publication_transition h
            WHERE h.predecessor=? AND h.claim_utc=? AND h.target=? AND h.candidate_sha256=?
              AND h.accepted_utc IS NULL AND NOT ${events('recovered')} AND NOT ${events('rollback-intent')})
        RETURNING event`, JSON.stringify({ retriedAt: iso() }), previous, claim.claim_utc, claim.target, claim.candidate_sha256,
      previous, claim.claim_utc, claim.target, claim.candidate_sha256).first();
      assert.equal(result?.event, 'activation-intent', 'Withdrawal activation retry already recorded or claim changed');
    },
    async recover(previous, claim, proof, envelope) {
      const key = publicationJournalWriteKey({ purpose: 'publication-claim-recovery', previous, claimAt: claim.claim_utc,
        candidate: claim.candidate_sha256 }, clock());
      if (!await permit(key, 1)) {
        const current = await read(previous);
        assert.ok(current?.recovered && current.claim_utc === claim.claim_utc, 'Publication recovery is outside its write budget');
        return;
      }
      assert.ok(envelope?.candidate_sha256 === claim.candidate_sha256 && typeof envelope.body === 'string' &&
        typeof envelope.signature === 'string', 'Publication recovery requires the original signed envelope');
      const stored = await event(previous, claim.claim_utc, 'recovered', JSON.stringify({ ...proof, envelope })).first();
      assert.equal(stored?.event, 'recovered', 'Exact claim changed before recovery acknowledgement');
    },
    async accept(previous, target, id, claimedAt, receipt, budget) {
      assert.ok(budget && clock() < budget.deadline, 'Publication acknowledgement needs budgeted reconciliation');
      const result = await stmt(`UPDATE hosted_publication_transition SET accepted_utc=?, receipt=?
        WHERE predecessor=? AND target=? AND candidate_sha256=? AND claim_utc=? AND accepted_utc IS NULL
          AND EXISTS (${unrecoveredPublicationClaim(true)}) RETURNING target`,
      iso(), JSON.stringify(receipt), previous, target, id, claimedAt, previous).first();
      assert.equal(result?.target, target, 'Exact publication acknowledgement was not committed');
    },
  };
}
