import assert from "node:assert/strict";
import { test } from "node:test";
import { withScopedExpiryFallback } from "./scoped-expiry-fallback.mjs";

const canonicalOrigin = "https://www.verdict.games";
const workerOrigin = "https://edge.example.net";
const generation = "a".repeat(64);
const expiresAt = 1797033600000;
const documents = ["/game/hades", "/developers/example"];
const underlying = { fetch: () => new Response(null, { status: 503 }) };
const setup = (now, certificate = true) => {
  const state = { checks: 0 };
  const binding = { prepare: () => ({ bind: (...args) => ({ first: async () => {
    state.checks++;
    assert.deepEqual(args, [generation, generation]);
    return certificate ? { permitted: 1 } : null;
  } }) }) };
  const worker = withScopedExpiryFallback(underlying, {
    canonicalOrigin, workerOrigin, generation, expiresAt, publicDocuments: documents,
  }, () => now);
  const env = { SCOPED_PUBLIC_CATALOGUE_ENABLED: "1", PUBLIC_CATALOGUE_GENERATION: generation, VISIBILITY: binding };
  return { state, send: (path, request, config) => worker.fetch(new Request(workerOrigin + path, request), { ...env, ...config }) };
};

test("uses the accepted scoped release until the deadline without an extra ledger read", async () => {
  const { send, state } = setup(expiresAt - 1);
  assert.equal((await send("/game/hades")).status, 503);
  assert.equal(state.checks, 0);
});

test("expired certified documents and sitemap use the incumbent once", async () => {
  const { send, state } = setup(expiresAt);
  const document = await send("/game/hades?tab=reviews");
  assert.equal(document.status, 307);
  assert.equal(document.headers.get("location"), canonicalOrigin + "/game/hades?tab=reviews&__vg_incumbent=1");
  assert.equal(document.headers.get("cache-control"), "no-store");
  const sitemap = await send("/sitemap-catalogue.xml", { method: "HEAD" });
  assert.equal(sitemap.headers.get("location"), canonicalOrigin + "/sitemap.xml?__vg_incumbent=1");
  assert.equal((await send("/game/hades?__vg_incumbent=1")).status, 503);
  assert.equal(state.checks, 2);
});

test("changes in certificate, binding or request leave the underlying denial in force", async () => {
  const stale = setup(expiresAt, false);
  assert.equal((await stale.send("/game/hades")).status, 503);
  const { send, state } = setup(expiresAt);
  for (const path of ["/game/withdrawn", "/game/%68ades", "/game/hades.html", "/api/library"]) {
    assert.equal((await send(path)).status, 503);
  }
  assert.equal((await send("/game/hades", { method: "POST" })).status, 503);
  assert.equal((await send("/game/hades", { headers: { RSC: "1" } })).status, 503);
  assert.equal((await send("/game/hades", { headers: { Authorization: "Bearer fixture" } })).status, 503);
  assert.equal((await send("/game/hades", {}, { SCOPED_PUBLIC_CATALOGUE_ENABLED: "0" })).status, 503);
  assert.equal(state.checks, 0);
});
