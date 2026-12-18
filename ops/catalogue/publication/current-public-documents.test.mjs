import { preparedOriginManifest } from "../edge/build-panel-origin.mjs";
import { signedOrigin } from "../edge/signed-origin.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { planFullCatalogueStage } from "./stage-full-catalogue.mjs";
import { projectCurrentPublicGame } from "../database/public-catalogue-projection.mjs";
import { bindCurrentPublicDocuments } from "./build-current-public-documents.mjs";
import { createCurrentPublicDocuments, createCurrentPublicRoute } from "./current-public-documents.mjs";
import { activateDirtyPublication, staticRouteIdentityDigest } from "./publish-dirty-catalogue.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { packGameApiAssets, verifyGameApiAssets, prepareGameApiAssets, preparePublishedEditorial } from "./game-api-projections.mjs";

const origin = "https://www.verdict.games";
const id = "00000000-0000-4000-8000-000000000011";
const game = "/game/fixture-title";
const developer = "/developers/fixture-studio";

test("incumbent route preserves private requests and declines fallback for uncertified catalogue pages", async () => {
  const generation = "a".repeat(64);
  const release = { origin, generation, expiresAt: 200, documents: [[game, game + ".html"], ["/", "/index.html"]],
    aliases: [], runtime: [] };
  const requests = [];
  let active = true;
  let withdrawDuringOrigin = false;
  const worker = createCurrentPublicRoute(release, (request, options) => {
    requests.push({ request, options });
    if (withdrawDuringOrigin) active = false;
    return new Response(null, { status: 307, headers: { Location: "/library", "Set-Cookie": "session=fixture" } });
  }, () => 100);
  const env = { PUBLIC_CATALOGUE_GENERATION: generation,
    VISIBILITY: { prepare: () => ({ bind: () => ({ first: () => active ? { permitted: 1 } : null }) }) },
    ASSETS: { fetch: request => { assert.equal(request.headers.has("Cookie"), false); return new Response("public"); } },
  };
  assert.equal(await (await worker.fetch(new Request(origin + game), env)).text(), "public");
  const callback = new Request(origin + "/api/auth/callback?code=fixture", { headers: { Cookie: "login=fixture" } });
  const returned = await worker.fetch(callback, env);
  assert.equal(returned.headers.get("Set-Cookie"), "session=fixture");
  assert.equal(returned.headers.get("Location"), "/library");
  assert.equal(requests.at(-1).request, callback);
  assert.deepEqual(requests.at(-1).options, { cache: "no-store", redirect: "manual" });
  assert.equal((await worker.fetch(new Request(origin + game, { headers: { RSC: "1" } }), env)).status, 307);
  assert.equal((await worker.fetch(new Request(origin + "/"), env)).status, 307);
  assert.equal((await worker.fetch(new Request(origin + game + ".html"), env)).status, 404);
  withdrawDuringOrigin = true;
  assert.equal((await worker.fetch(new Request(origin + game, { headers: { RSC: "1" } }), env)).status, 503);
  assert.equal((await worker.fetch(new Request(origin + game, { headers: { Cookie: "login=fixture" } }), env)).status, 503);
  assert.equal((await worker.fetch(callback, env)).status, 307);
});

test("public documents use certified bytes, reject implementation files, and recheck visibility before streaming", async () => {
  const directory = mkdtempSync(join(tmpdir(), "verdict-current-documents-"));
  const paths = ["/", "/about", "/calendar", "/compare", "/deals", "/explore", "/free-to-play",
    "/lists", "/news", "/privacy", "/reviews", "/search", "/terms", game, developer];
  const documents = Object.fromEntries(paths.map(path => [
    path === "/" ? "index.html" : path.slice(1) + ".html",
    `<link rel="canonical" href="${origin + path}"><p>${[game, developer].includes(path) ? id : path}</p>`,
  ]));
  documents["sitemap.xml"] = paths.map(path => `<loc>${origin + path}</loc>`).join("");
  documents["sitemap-catalogue.xml"] = documents["sitemap.xml"];
  documents["VERDICT_LOGO_main.png"] = "verified logo";
  documents["_next/static/site.js"] = "export {};";
  documents["catalogue-igdb.json"] = JSON.stringify({ games: [{ id, slug: "fixture-title", igdb_id: 202 }] });
  const projection = { before: "2", games: [{ id, slug: "fixture-title" }] };
  const projectionDigest = migrationDigest(projection);
  const prepared = prepareGameApiAssets({ projection, ids: [id], now: 100, expiresAt: 190,
    receipt: { before: "2", projectionDigest, visibleIdentitySha256: migrationDigest([[id, "fixture-title"]]) },
    rank: () => [[id, { all: [], quality: [] }]],
  });
  Object.assign(documents, Object.fromEntries(prepared.assets));
  const hashes = {};
  for (const [path, body] of Object.entries(documents)) {
    const output = join(directory, path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, body);
    hashes[path] = createHash("sha256").update(body).digest("hex");
  }
  const source = { origin, games: [{ id, slug: "fixture-title", developer: "Fixture Studio", cover_image: "example.png" }],
    aliases: { "old-fixture": "fixture-title" } };
  const state = { epoch: 0, pending: 0, denied: [] };
  const manifest = { epoch: state.epoch, expiresAt: 200, artifacts: { static: migrationDigest(hashes) },
    dirtySource: { before: "2", publicDocuments: true, projectionDigest, aliasOwners: [["old-fixture", id]],
      gameApiAssets: prepared.receipt,
      igdbInventorySha256: hashes["catalogue-igdb.json"],
      staticRouteIdentitySha256: staticRouteIdentityDigest(source.games, [["old-fixture", id]]),
      distributionReceipt: { before: "2", projectionDigest, receiptDigest: "f".repeat(64) } },
    visibleIdentitySha256: migrationDigest([[id, "fixture-title"]]), tombstonesSha256: migrationDigest([]) };
  const generation = migrationDigest(manifest);
  const plan = { generation, manifestSha256: generation, manifest };
  const release = await bindCurrentPublicDocuments(plan, directory, source, state, hashes, 100);
  await assert.rejects(bindCurrentPublicDocuments(plan, directory, source, { ...state, epoch: 1 }, hashes, 100), /epoch moved/);
  await assert.rejects(bindCurrentPublicDocuments(plan, directory, source, state, { ...hashes, "index.html": "a".repeat(64) }, 100),
    /differ from the publication plan/);
  await assert.rejects(bindCurrentPublicDocuments(plan, directory, { ...source, aliases: { "other-alias": "fixture-title" } }, state, hashes, 100),
    /Alias ownership inventory differs/);

  // The serving release has a full D1 stage, never an incremental receipt.
  const frozenProjection = { schemaVersion: 1, before: "2", players: [], mobile: [],
    games: [projectCurrentPublicGame({ ...source.games[0], title: "Fixture", is_adult: false })] };
  const digest = migrationDigest(frozenProjection);
  const authority = { kind: "frozen-projection", complete: true, controlsSha256: "c".repeat(64), projectionSha256: digest };
  const seal = { before: "2", projectionDigest: digest, visibleIdentitySha256: manifest.visibleIdentitySha256,
    servingPlanSha256: "b".repeat(64) };
  const stage = planFullCatalogueStage({ projection: frozenProjection, source: authority, d1Receipt: seal }).receipt;
  const { dirtySource, ...base } = manifest;
  const frozenDocuments = { kind: "frozen-documents-v1", deniedIdentitiesSha256: migrationDigest([]), stage, seal, source: authority, projectionDigest: digest,
    gameApiAssets: { ...prepared.receipt, projectionDigest: digest }, aliasOwners: dirtySource.aliasOwners,
    staticRouteIdentitySha256: staticRouteIdentityDigest(frozenProjection.games, dirtySource.aliasOwners),
    igdbInventorySha256: dirtySource.igdbInventorySha256 };
  const frozenSource = { ...source, games: frozenProjection.games, projection: frozenProjection, frozenDocuments };
  function bindFrozen(overrides = {}, input = frozenSource, now = 100) {
    const item = { ...base, fullCatalogueStage: stage.stage, sourceDigest: digest,
      servingPlanSha256: seal.servingPlanSha256, servingStaticCheckpointSha256: "d".repeat(64),
      frozenDocumentsSha256: migrationDigest(frozenDocuments), ...overrides };
    const pin = migrationDigest(item);
    return bindCurrentPublicDocuments({ generation: pin, manifestSha256: pin, manifest: item },
      directory, input, state, hashes, now);
  }
  assert.deepEqual((await bindFrozen()).gameApi, release.gameApi);
  await assert.rejects(bindFrozen({ dirtySource }), /ambiguous/);
  await assert.rejects(bindFrozen({ servingPlanSha256: "a".repeat(64) }), /seal mismatch/);
  await assert.rejects(bindFrozen({ frozenDocumentsSha256: "e".repeat(64) }), /ambiguous/);
  await assert.rejects(bindFrozen({}, { ...frozenSource, games: [{ ...frozenSource.games[0], title: "Changed" }] }), /projection changed/);
  await assert.rejects(bindFrozen({}, frozenSource, 190), /expired/);

  using sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../database/withdrawal-ledger.sql", import.meta.url), "utf8"));
  sql.prepare("INSERT INTO visibility_certificate VALUES(?,?,0)").run(generation, generation);
  sql.prepare("UPDATE visibility_epoch SET active_generation=?").run(generation);
  let assetReads = 0;
  let withdrawal = false;
  let now = 100;
  const env = { PUBLIC_CATALOGUE_GENERATION: generation, VISIBILITY: {
    prepare: statement => ({ bind: (...args) => ({ first: () => sql.prepare(statement).get(...args) }) }),
  }, ASSETS: { fetch(request) {
    assetReads++;
    assert.equal(request.headers.has("Cookie"), false);
    assert.equal(request.headers.has("If-None-Match"), false);
    if (withdrawal) sql.exec("UPDATE visibility_epoch SET epoch=epoch+1");
    const content = request.method === "HEAD" ? null : documents[new URL(request.url).pathname.slice(1)];
    return new Response(content, { headers: { "Content-Type": new URL(request.url).pathname.endsWith(".json")
      ? "application/json" : "text/html" } });
  } } };
  const worker = createCurrentPublicDocuments(release, () => now);
  const binding = { origin, generation, expires: release.expiresAt, runtime: release.runtime };
  assert.throws(() => preparedOriginManifest({ ...binding, origin: "https://other.example" }, release), /origin mismatch/);
  assert.throws(() => preparedOriginManifest({ ...binding, runtime: [] }, release), /inventory mismatch/);
  const edge = signedOrigin(preparedOriginManifest(binding, release), {
    fetch() { assert.fail("Logo escaped to application fallback"); }
  }, () => now);
  const logo = () => edge.fetch(new Request(origin + "/_next/image?url=%2FVERDICT_LOGO_main.png&w=96&q=75",
    { headers: { Cookie: "private=1" } }), { ...env, SIGNED_CATALOGUE: { fetch: req => worker.fetch(req, env) } });
  const sitemap = path => edge.fetch(new Request(origin + path), {
    ...env, SIGNED_CATALOGUE: { fetch: req => worker.fetch(req, env) }
  });
  for (const path of ["/sitemap.xml", "/sitemap-catalogue.xml"]) {
    assert.equal(await (await sitemap(path)).text(), documents["sitemap.xml"]);
  }
  assert.equal(await (await logo()).text(), "verified logo");
  const send = (path, method = "GET", overrides = {}) => worker.fetch(new Request(origin + path, {
    method, headers: { Cookie: "test=private", "If-None-Match": '"stale"' },
  }), { ...env, ...overrides });
  assert.equal((await send("/game/old-fixture")).headers.get("location"), game);
  assert.equal((await send(game + "/")).status, 308);
  assert.equal((await send(game + ".html")).status, 404);
  assert.equal((await send(game + ".txt")).status, 404);
  assert.equal((await send("/api/auth/me")).status, 404);
  assert.equal((await send(game, "GET", { PUBLIC_CATALOGUE_GENERATION: "other" })).status, 503);
  assert.equal(await (await send(game)).text(), documents[game.slice(1) + ".html"]);
  const studio = await send(developer, "HEAD");
  assert.equal(studio.status, 200);
  assert.equal(studio.headers.get("X-Robots-Tag"), null);
  assert.equal(await studio.text(), "");
  assert.equal((await send("/_next/static/site.js")).status, 200);
  const inventory = await send("/catalogue-igdb.json");
  assert.equal(inventory.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(inventory.headers.get("X-Verdict-Artifact-Sha256"), hashes["catalogue-igdb.json"]);
  assert.equal(await inventory.text(), documents["catalogue-igdb.json"]);
  const related = await send("/api/games/fixture-title/related?limit=999");
  assert.deepEqual(await related.json(), { success: true, data: [] });
  assert.equal(related.headers.get("X-Verdict-Canonical-Slug"), "fixture-title");
  const requirements = await send("/api/games/fixture-title/system-requirements");
  assert.deepEqual(await requirements.json(), { success: true, data: { requirements: null } });
  assert.equal((await send("/game-api-assets/fixture-title/related.json")).status, 404);
  assert.equal((await send("/api/games/fixture-title/community-reviews")).status, 404);
  assert.equal((await send("/api/games/fixture-title/editorial")).status, 404);
  now = 190;
  assert.equal((await send("/api/games/fixture-title/system-requirements")).status, 503);
  now = 100;
  withdrawal = true;
  assert.equal((await send(developer)).status, 503);
  assert.equal((await send(game)).status, 503);
  const staleAlias = await send("/game/old-fixture");
  assert.equal(staleAlias.status, 503);
  assert.equal(staleAlias.headers.get("Location"), null);
  assert.equal(staleAlias.headers.get("Cache-Control"), "no-store");
  assert.equal((await send("/catalogue-igdb.json")).status, 503);
  assert.equal((await send("/api/games/fixture-title/related")).status, 503);
  assert.equal((await logo()).status, 503);
  assert.equal((await sitemap("/sitemap.xml")).status, 503);
  assert.equal(assetReads, 10);
  now = 200;
  assert.equal((await send(game)).status, 503);
});

test("encoded catalogue URLs enforce the same generation and preserve original private requests", async () => {
  const generation = "a".repeat(64);
  const related = "/api/games/fixture-title/related";
  const file = "/game-api-assets/fixture-title/related.json";
  const release = { origin, generation, expiresAt: 200,
    documents: [[game, game + ".html"], [developer, developer + ".html"]],
    aliases: [["/game/old-fixture", game]], runtime: [],
    gameApi: [[related, { file, slug: "fixture-title", kind: "related", expiresAt: 190 }]] };
  let active = true;
  const originRequests = [];
  const worker = createCurrentPublicRoute(release, request => {
    originRequests.push(request);
    return new Response("incumbent");
  }, () => 100);
  const env = { PUBLIC_CATALOGUE_GENERATION: generation,
    VISIBILITY: { prepare: () => ({ bind: () => ({ first: () => active ? { permitted: 1 } : null }) }) },
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, file);
      return Response.json({ all: [], quality: [] });
    } },
  };
  const request = (path, headers) => new Request(origin + path, { headers });
  const encodedGame = "/game/%66ixture-title";
  const encodedDeveloper = "/developers/fixture%2Dstudio";
  const encodedAlias = "/game/%6Fld-fixture";
  const encodedRelated = "/api/games/fixture-title/%72elated";
  for (const [path, canonical, status] of [[encodedGame, game, 308], [encodedDeveloper, developer, 308], [encodedAlias, game, 307]]) {
    const response = await worker.fetch(request(path + "?ref=fixture"), env);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Location"), canonical + "?ref=fixture");
  }
  assert.deepEqual(await (await worker.fetch(request(encodedRelated), env)).json(), { success: true, data: [] });
  for (const path of [encodedGame + "%2Ehtml", "/game%2Dapi-assets/fixture-title/related.json", file]) {
    assert.equal((await worker.fetch(request(path), env)).status, 404);
  }
  const privateRequest = request(encodedGame, { Cookie: "session=fixture" });
  assert.equal(await (await worker.fetch(privateRequest, env)).text(), "incumbent");
  assert.deepEqual(originRequests, [privateRequest]);
  active = false;
  for (const path of [encodedGame, encodedDeveloper, encodedAlias, encodedRelated]) {
    assert.equal((await worker.fetch(request(path), env)).status, 503);
    assert.equal((await worker.fetch(request(path, { RSC: "1" }), env)).status, 503);
  }
  assert.deepEqual(originRequests, [privateRequest]);
});

test("public editorial projection includes only published rows and selected public author fields", () => {
  const review = { game_id: id, id, is_published: true, title: "Review", content: "Published",
    score: 84, verdict_label: "Recommended", pros: ["Controls"], cons: [], playtime_hours: 10,
    platform_played: "PC", version_reviewed: null, is_featured: false, published_at: "2026-11-27T00:00:00Z",
    profiles: { id, username: "reviewer", display_name: null, avatar_url: null, auth_id: "private" } };
  const game = { id, slug: "fixture-title" };
  const projected = preparePublishedEditorial(game, [review, { ...review, is_published: false, content: "Draft" }]);
  const [publicReview] = projected.data.reviews;
  assert.equal(projected.data.reviews.length, 1);
  assert.equal(publicReview.content, "Published");
  assert.equal(Object.hasOwn(publicReview.profiles, "auth_id"), false);
  assert.throws(() => preparePublishedEditorial(game, [{ ...review, game_id: "different" }]), /identity or date/);
});

test("system requirements use exact, fresh provider evidence for the certified Steam mapping", () => {
  const title = "Fixture";
  const projection = { before: "2", games: [{ id, slug: "fixture-title", title, steam_app_id: 222 }] };
  const receipt = { before: "2", projectionDigest: migrationDigest(projection),
    visibleIdentitySha256: migrationDigest([[id, "fixture-title"]]) };
  const now = Date.parse("2026-11-29T12:00:00Z");
  const provider = { id, appId: 222, observedAt: now - 60_000,
    response: { success: true, data: { steam_appid: 222, type: "game" } } };
  const requirements = { pc: { minimum: { OS: "Windows" } } };
  const options = { projection, receipt, ids: [id], now, expiresAt: now + 60_000,
    rank: () => [[id, { all: [], quality: [] }]], parseRequirements: () => requirements };
  const path = "game-api-assets/fixture-title/system-requirements.json";
  assert.equal(prepareGameApiAssets(options).assets.has(path), false);
  const packed = prepareGameApiAssets({ ...options, steam: [provider] });
  assert.deepEqual(JSON.parse(packed.assets.get(path)), { success: true, data: { title, steamAppId: 222, requirements } });
  assert.throws(() => prepareGameApiAssets({ ...options, steam: [{ ...provider, appId: 223 }] }), /Unverified Steam/);
  assert.throws(() => prepareGameApiAssets({ ...options, steam: [{ ...provider, observedAt: now + 1 }] }), /Unverified Steam/);
});

test("dirty activation requires live Worker-first and withdrawal evidence before serving or acknowledging", async () => {
  const projectionDigest = "f".repeat(64);
  const distributionReceipt = { before: "12", projectionDigest };
  const sourceBinding = { projectRef: "vjzsvnaswronkctazarn", authority: id };
  const manifest = { sourceFromRevision: 20, sourceRevision: 21, epoch: 1, expiresAt: 1000,
    visibleIdentitySha256: "a".repeat(64), tombstonesSha256: migrationDigest([]), artifacts: { static: "e".repeat(64) },
    dirtySource: { publicDocuments: true, start: "11", before: "12", projectionDigest, removed: [], distributionReceipt,
      sourceBinding, aliasOwners: [["old-fixture", id]] } };
  const generation = migrationDigest(manifest);
  const plan = { manifest, generation, manifestSha256: generation };
  const events = [];
  const options = { plan, now: 100,
    readD1Receipt: async () => ({ ...distributionReceipt, visibleIdentitySha256: manifest.visibleIdentitySha256 }),
    readDistributionReceipt: async () => distributionReceipt,
    acknowledge: async () => (events.push("ack"), true),
    ledger: { publicationState: async () => ({ epoch: 1, pending: 0, denied: [] }),
      activate: async () => { events.push("activate"); } },
  };
  await assert.rejects(activateDirtyPublication(options), /live hosted, alias and withdrawal/);
  const hosted = { generation, staticSha256: manifest.artifacts.static, versionId: id, workerFirst: false };
  const change = { revision: "21", dataset: "editorial_reviews", entity_id: id,
    operation: "DELETE", requires_withdrawal_check: true };
  using primary = new DatabaseSync(":memory:");
  for (const file of ["withdrawal-ledger.sql", "source-mutation-barrier.sql"]) {
    primary.exec(readFileSync(new URL("../database/" + file, import.meta.url), "utf8"));
  }
  primary.exec("UPDATE visibility_epoch SET epoch=1");
  const primaryLedger = { prepare: statement => ({ bind: () => ({ first: () => primary.prepare(statement).get() }) }) };
  options.documents = { readHostedReceipt: async () => hosted, primaryLedger, readAliasOwners: async () => [],
    verifySourceCutoff: async () => false,
    source: { readHead: async () => "21", readPage: async () => [change] }, readHandoff: async () => null };
  await assert.rejects(activateDirtyPublication(options), /Worker-first/);
  hosted.workerFirst = true;
  await assert.rejects(activateDirtyPublication(options), /no supported D1 ledger/);
  assert.deepEqual(events, []);
  change.requires_withdrawal_check = false;
  await assert.rejects(activateDirtyPublication(options), /authoritative owner/);
  assert.deepEqual(events, []);
  options.documents.readAliasOwners = async names => names.map(name => [name, id]);
  await assert.rejects(activateDirtyPublication(options), /dirty source authority or checkpoint no longer matches/);
  assert.deepEqual(events, []);
  options.documents.verifySourceCutoff = async (before, binding) => {
    assert.deepEqual(binding, sourceBinding);
    return before === "12";
  };
  primary.prepare("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES(?,?)").run(id, generation);
  primary.prepare(`UPDATE source_mutation_barrier SET outcome='committed',source_xid='12',receipt_sha256=?,deleted_games_json='[]'
    WHERE command_id=?`).run(generation, id);
  primary.exec("UPDATE visibility_epoch SET epoch=1");
  await assert.rejects(activateDirtyPublication(options), /newer than the candidate/);
  primary.exec("UPDATE source_mutation_barrier SET source_xid='11'");
  assert.equal(await activateDirtyPublication(options), generation);
  assert.deepEqual(events, ["activate", "ack"]);
});

test("packed panels pin each identity and expiry, never expose neighbours, and recheck withdrawals", async () => {
  const peer = "00000000-0000-4000-8000-000000000012";
  const games = [{ id, slug: "a" }, { id: peer, slug: "b" }];
  const projection = { before: "2", games };
  const projectionDigest = migrationDigest(projection);
  const single = prepareGameApiAssets({ projection, ids: [peer, id], now: 100, expiresAt: 190,
    receipt: { before: "2", projectionDigest, visibleIdentitySha256: migrationDigest([[id, "a"], [peer, "b"]]) },
    rank: () => games.map(g => [g.id, { all: games.filter(other => other !== g), quality: [] }]),
  });
  single.receipt.files["game-api-assets/a/related.json"].expiresAt = 160;
  const { assets, receipt } = packGameApiAssets(single);
  assert.equal(assets.size, 1);
  const [[path, bytes]] = assets;
  const hashes = { [path]: createHash("sha256").update(bytes).digest("hex") };
  const verify = inventory => verifyGameApiAssets(receipt, inventory, hashes, projectionDigest, 200);
  assert.throws(() => verify([games[0]]));
  const gameApi = verify(games);
  const members = receipt.files[path].members;
  members[2].id = id;
  assert.throws(() => verify(games), /duplicate/);
  const generation = "a".repeat(64);
  let now = 150, allowed = true, withdraw = false, raw = bytes;
  const worker = createCurrentPublicDocuments({ origin, generation, expiresAt: 200, gameApi }, () => now);
  const env = { PUBLIC_CATALOGUE_GENERATION: generation,
    VISIBILITY: { prepare: () => ({ bind: () => ({ first: () => allowed ? { permitted: 1 } : null }) }) },
    ASSETS: { fetch: () => {
      if (withdraw) allowed = false;
      return new Response(raw);
    } },
  };
  const get = (url, method = "GET") => worker.fetch(new Request(origin + url, { method }), env);
  assert.equal((await get("/" + path)).status, 404);
  assert.deepEqual(await (await get("/api/games/a/related")).json(), { success: true, data: [games[1]] });
  assert.deepEqual(await (await get("/api/games/b/system-requirements")).json(),
    { success: true, data: { requirements: null } });
  assert.equal((await get("/api/games/b/related", "HEAD")).body, null);
  now = 160;
  assert.equal((await get("/api/games/a/related")).status, 503);
  assert.equal((await get("/api/games/b/related")).status, 200);
  raw = JSON.stringify(JSON.parse(bytes).reverse());
  assert.equal((await get("/api/games/b/related")).status, 503);
  raw = bytes;
  withdraw = true;
  assert.equal((await get("/api/games/b/system-requirements")).status, 503);
});
