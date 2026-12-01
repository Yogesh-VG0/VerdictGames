import assert from "node:assert/strict";
import test from "node:test";
import { appendFrozenPage, reconcileFrozenAliases, validateFreezeEvidence } from "./read-frozen-catalogue.mjs";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = Date.parse("2026-12-01T09:00:00Z");
const evidence = {
  kind: "offline-public-writer-freeze-v1", projectRef: "vjzsvnaswronkctazarn", commit: "a".repeat(40),
  verifiedAt: "2026-12-01T08:59:00Z", expiresAt: "2026-12-01T09:07:00Z",
  controlsReceiptSha256: "b".repeat(64), ingressClosed: true, directApiWritesDenied: true,
  scheduledWritersStopped: true, restorePathVerified: true,
  diskIo: { balance: 99, observedAt: "2026-12-01T08:59:00Z" },
};

test("a fresh production freeze binds the exact project, control receipts and expiry", () => {
  assert.equal(validateFreezeEvidence(evidence, now), Date.parse(evidence.expiresAt));
  assert.throws(() => validateFreezeEvidence({ ...evidence, restorePathVerified: false }, now), /rollback evidence/);
  assert.throws(() => validateFreezeEvidence({ ...evidence, projectRef: "a".repeat(20) }, now), /writer-freeze/);
  assert.throws(() => validateFreezeEvidence({ ...evidence, diskIo: { ...evidence.diskIo, balance: 24 } }, now), /writer-freeze/);
  assert.throws(() => validateFreezeEvidence(evidence, Date.parse(evidence.expiresAt)), /writer-freeze/);
});

test("frozen aliases retain retired owners without returning them as public redirects", () => {
  const canonical = [{ slug: "modern", id: id(1) }];
  const registry = [{ slug: "old-alias", game_id: id(1) }, { slug: "retired", game_id: id(2) }];
  assert.deepEqual(reconcileFrozenAliases(canonical, registry, [{ slug: "old-alias", id: id(1) }]), {
    aliases: [{ slug: "old-alias", id: id(1) }], retired: [{ slug: "retired", id: id(2) }],
  });
  assert.throws(() => reconcileFrozenAliases(canonical, registry, [{ slug: "retired", id: id(1) }]), /Conflicting alias owners/);
  assert.throws(() => reconcileFrozenAliases(canonical, [{ slug: "modern", game_id: id(2) }], []), /Canonical slug conflicts/);
});

test("page replay advances a UUID cursor and handles exact boundaries", () => {
  const games = Array.from({ length: 48 }, (_, i) => ({ game: { id: id(i + 1) } }));
  const state = appendFrozenPage({ dataset: 0, cursor: null, bytes: 0 }, "games", games);
  assert.equal(state.cursor, id(48));
  assert.throws(() => appendFrozenPage(state, "games", games.slice(-1)), /cursor did not advance/);
  assert.throws(() => appendFrozenPage(state, "players", []), /page order changed/);
  const players = appendFrozenPage(state, "games", []);
  assert.deepEqual(appendFrozenPage(players, "players", [{ id: id(2) }]),
    { dataset: 2, cursor: null, bytes: players.bytes + Buffer.byteLength(JSON.stringify([{ id: id(2) }])) });
  assert.throws(() => appendFrozenPage({ ...state, bytes: 100 * 1024 ** 2 }, "games", []), /byte budget/);
});
