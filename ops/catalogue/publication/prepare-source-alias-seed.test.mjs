import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareAliasSeed } from "./prepare-source-alias-seed.mjs";

const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const games = [{ id: first, slug: "first" }, { id: second, slug: "second" }];
const incumbent = { "older-first": "first", "old-second": "second" };
const input = { before: "300", games, aliases: incumbent };

test("makes deterministic owner-only seed batches within the existing RPC bound", () => {
  const aliases = { ...incumbent };
  for (let index = 0; index < 100; index++) aliases["retired-" + String(index).padStart(3, "0")] = "first";
  const plan = prepareAliasSeed({ ...input, aliases }, incumbent);
  assert.equal(plan.aliasCount, 102);
  assert.deepEqual(plan.batches.map(batch => batch.length), [100, 2]);
  assert.deepEqual(plan.batches[0].slice(0, 2), [
    { alias: "old-second", canonical: "second", game_id: second },
    { alias: "older-first", canonical: "first", game_id: first },
  ]);
  const reordered = Object.fromEntries(Object.entries(aliases).reverse());
  assert.deepEqual(prepareAliasSeed({ ...input, games: [...games].reverse(), aliases: reordered }, incumbent), plan);
});

test("rejects missing incumbent redirects, reused canonical names and alias chains", () => {
  assert.throws(() => prepareAliasSeed({ ...input, aliases: {} }, incumbent), /unresolved/);
  assert.throws(() => prepareAliasSeed({ ...input, aliases: { ...incumbent, first: "second" } }, incumbent), /conflicting/);
  assert.throws(() => prepareAliasSeed({ ...input, aliases: { ...incumbent, chained: "older-first" } }, incumbent), /directly/);
  assert.throws(() => prepareAliasSeed({ ...input, before: undefined }, incumbent), /cutoff/);
});
