import assert from "node:assert/strict";
import { collectCapturedCatalogueWindow } from "./captured-catalogue-window.mjs";
import { activatePlannedCatalogue } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

/** Verify committed source evidence against the independently stored D1 barriers. */
export async function verifyCapturedWithdrawals({ source, ledger, readHandoff, plan }) {
  const { sourceFromRevision, sourceRevision } = plan.manifest;
  assert.ok(Number.isSafeInteger(sourceFromRevision) && Number.isSafeInteger(sourceRevision),
    "Missing certified source revision range");
  const through = String(sourceRevision);
  const window = await collectCapturedCatalogueWindow(source, { after: String(sourceFromRevision), through });
  const verified = new Set();
  for (const change of window.withdrawalChecks) {
    // D1's current deny ledger is game-scoped. Other entity withdrawals
    // need an equivalent handoff before a plan may use this activation path.
    assert.equal(change.dataset, "games", "Source withdrawal has no supported D1 ledger");
    const gameId = change.previous_entity_id ?? change.entity_id;
    if (change.operation === "DELETE" && ledger.readDeletedGame) {
      const deletion = await ledger.readDeletedGame(gameId);
      if (deletion) {
        assert.equal(deletion.slug, change.previous_slug, "Committed deletion has a different canonical slug");
        continue;
      }
    }
    const handoff = await readHandoff(change.revision);
    assert.ok(handoff?.captureRevision === change.revision &&
      handoff.gameId === gameId && handoff.slug === change.previous_slug &&
      typeof handoff.commandId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(handoff.commandId) &&
      Number.isSafeInteger(handoff.ledgerRevision) && handoff.ledgerRevision > 0 && !verified.has(handoff.commandId),
    "Missing exact committed source handoff");
    const reservation = await ledger.readReservation(handoff.commandId);
    assert.ok(reservation?.game_id === gameId && reservation.slug === handoff.slug &&
      reservation.action === "withdraw" && reservation.source_revision === handoff.ledgerRevision,
    "Missing exact confirmed D1 withdrawal");
    verified.add(handoff.commandId);
  }
  const state = await ledger.publicationState();
  assert.ok(state.pending === 0 && state.epoch === plan.manifest.epoch &&
    migrationDigest([...state.denied].sort()) === plan.manifest.tombstonesSha256,
  "D1 deny set or epoch differs from the certified plan");
  assert.equal(await source.readHead(), through, "Source watermark changed before activation");
  return through;
}

/** Acknowledgement follows activation so an ambiguous failure cannot authorize pruning. */
export async function activateCapturedCatalogue({ source, ledger, readHandoff, acknowledge, plan, now = Date.now() }) {
  const through = await verifyCapturedWithdrawals({ source, ledger, readHandoff, plan });
  await activatePlannedCatalogue(ledger, plan, now);
  // The ledger's compare-and-set also checks the visibility epoch. A newer
  // D1 withdrawal between the source check and activation defeats the switch.
  assert.equal(await acknowledge(through), true, "Active generation could not be acknowledged");
  return plan.generation;
}
