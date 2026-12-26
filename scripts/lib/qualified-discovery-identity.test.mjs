import assert from "node:assert/strict";
import { test } from "node:test";
import { pickIgdbStorefrontCandidate, pickNewIdentityCandidate, prepareHostedDiscoveryIdentity, prepareIdentityEvidence, prepareIgdbStorefrontIdentity,
  prepareNintendoDiscoveryIdentity, readNintendoProductEvidence, readRecentDiscoveryCandidate } from "./qualified-discovery-identity.mjs";
import { getProvider, providerBudgets } from "./maintenance-provider-budget.mjs";
import { RawgRequestError } from "./rawg-client.mjs";
import { isPublicContentAllowed, isPublicRawgContentAllowed } from "../../src/lib/utils/public-safety.mjs";
import { discoveryCandidateWindow, discoveryReleaseWindow, discoveryReviewTurn, prepareCatalogueDiscovery } from "./discovery-snapshot.mjs";

const candidate = { slug: "fixture-new-game", title: "Fixture New Game", providerId: 1, releaseDate: "2026-12-03" };
const record = { slug: candidate.slug, title: candidate.title, rawg_id: 1, steam_app_id: 2,
  igdb_id: 3, release_date: candidate.releaseDate };
const rawg = { id: 1, slug: candidate.slug };
const steam = { type: "game", steam_appid: 2, name: candidate.title };
const checks = { slugify: value => value.toLowerCase().replaceAll(" ", "-"), isPublicContentAllowed, isPublicRawgContentAllowed };

function readOnly(found) {
  const executed = [];
  return { executed, async begin(mode, work) {
    assert.equal(mode, "read only");
    const query = async fragments => {
      const sql = fragments.join("?").trim();
      assert.match(sql, /^(?:SELECT|SET LOCAL)/);
      executed.push(sql);
      return sql.startsWith("SELECT") ? [{ found }] : [];
    };
    query.json = value => value;
    return work(query);
  } };
}

test('Nintendo qualification binds exact product, edition, publisher, platform and date without a Steam or RAWG identity', async () => {
  const url = 'https://www.nintendo.com/us/store/products/metroid-ravenous-switch-2/';
  const sku = '7100135071';
  const nsuid = '70010000135071';
  const title = 'Metroid™ Ravenous';
  const day = '2027-01-28';
  const nextData = { props: { pageProps: { analytics: { product: { sku, nsuid, name: title } },
    initialApolloState: { [`Product:{"sku":"${sku}"}`]: { sku, nsuid, name: title, isUpgrade: false,
      releaseDate: day + 'T00:00:00.000Z' } } } } };
  const product = { '@type': ['VideoGame', 'Product'], name: title, sku, gamePlatform: 'Nintendo Switch 2',
    publisher: { name: 'Nintendo' }, contentRating: 'Teen',
    offers: { url: new URL(url).pathname, price: '59.99' } };
  const storefront = item => readNintendoProductEvidence(
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>` +
    `<script type="application/ld+json">${JSON.stringify({ '@graph': [item] })}</script>`, url);
  const evidence = storefront(product);
  assert.equal(evidence.id, nsuid);
  assert.equal(evidence.releaseDate, day);
  assert.equal(storefront({ ...product, sku: '7100135072' }), null);
  const timestamp = Date.parse(day) / 1000;
  const igdb = { id: 25, name: 'Metroid Ravenous', slug: 'metroid-ravenous', game_type: 0,
    first_release_date: timestamp, release_dates: [{ date: timestamp, date_format: { format: 'YYYYMMDD' },
      status: { name: 'Full Release' } }], platforms: [{ name: 'Nintendo Switch 2' }],
    cover: { image_id: 'co123' }, screenshots: [{ image_id: 'sc123', width: 1920, height: 1080 }],
    involved_companies: [{ developer: true, publisher: true, company: { name: 'Nintendo' } }] };
  const now = new Date('2026-12-09');
  const verify = (provider, row, claimed = false) => prepareNintendoDiscoveryIdentity(readOnly(claimed), provider, url,
    { now, readStore: async () => row, hasCapacity: () => true });
  const proof = await verify(igdb, evidence);
  assert.deepEqual(proof.mappings, [['igdb', '25'], ['nintendo', nsuid]]);
  assert.equal(proof.record.rawg_id, null);
  assert.equal(proof.record.steam_app_id, null);
  assert.equal(proof.record.steam_url, null);
  assert.equal(await verify(igdb, { ...evidence, platform: 'Nintendo Switch' }), null);
  assert.equal(await verify(igdb, { ...evidence, releaseDate: '2027-01-29' }), null);
  assert.equal(await verify(igdb, { ...evidence, rating: 'Adults Only' }), null);
  assert.equal(await verify(igdb, evidence, true), null);
});

test('an independent IGDB and Steam identity requires the same edition, companies and dated release', async () => {
  const created = new Date('2026-11-30T12:00:00Z');
  const release = Date.parse('2026-12-03T00:00:00Z') / 1000;
  const igdb = { id: 123, slug: 'fixture-new-game', name: candidate.title, game_type: 0,
    summary: 'A storefront fixture with a distinct identity.', first_release_date: release,
    release_dates: [{ date: release, date_format: { format: 'YYYYMMDD' }, status: { name: 'Full Release' } }],
    platforms: [{ name: 'PC (Microsoft Windows)' }], cover: { image_id: 'co123' },
    screenshots: [{ image_id: 'sc123', width: 1920, height: 1080 }],
    involved_companies: [{ developer: true, company: { name: 'Fixture Studio' } },
      { publisher: true, company: { name: 'Fixture Publisher' } }],
    websites: [{ url: 'https://store.steampowered.com/app/2/' }] };
  const storefront = { ...steam, developers: ['Fixture Studio'], publishers: ['Fixture Publisher'], platforms: { windows: true },
    release_date: { coming_soon: true, date: 'Dec 3, 2026' }, content_descriptors: { ids: [] }, is_free: false };
  const reasons = [];
  const sql = readOnly(false);
  const qualify = (game, store, database = sql) => prepareIgdbStorefrontIdentity(database, game, {
    now: created, hasCapacity: () => true, onDeferred: reason => reasons.push(reason), readStore: async appId => {
      assert.equal(appId, 2);
      return store;
    },
  });
  const proof = await qualify(igdb, storefront);
  const external = uid => ({uid,external_game_source:{name:'Steam'}});
  assert.ok(await qualify({...igdb,external_games:[external('2')]},storefront));
  assert.equal(await qualify({...igdb,external_games:[external('2'),external('4')]},storefront),null);
  assert.equal(reasons.pop(),'igdb-identity');
  assert.ok(proof, reasons.join(', '));
  assert.equal(proof.state, 'qualified-private-proposal');
  assert.equal(proof.record.rawg_id, null);
  assert.equal(proof.record.igdb_id, 123);
  assert.deepEqual(proof.mappings, [['igdb', '123'], ['steam', '2']]);
  assert.equal(proof.record.release_status, 'upcoming');
  assert.equal(await qualify(igdb, { ...storefront, release_date: { coming_soon: true, date: 'Dec 2, 2026' } }), null);
  assert.equal(await qualify(igdb, { ...storefront, content_descriptors: { ids: [3, 5] } }), null);
  assert.equal(await qualify(igdb, { ...storefront, publishers: ['Wrong Publisher'] }), null);
  assert.equal(await qualify({ ...igdb, websites: [...igdb.websites, { url: 'https://store.steampowered.com/app/3/' }] }, storefront), null);
  assert.equal(await qualify(igdb, storefront, readOnly(true)), null);
  assert.deepEqual(reasons, ['release-date-conflict', 'steam-identity', 'company-evidence', 'igdb-identity', 'source-identity-or-ownership']);

  const alternate = { ...igdb, id: 124, name: 'Another Valid Game', slug: 'another-valid-game',
    websites: [{ url: 'https://store.steampowered.com/app/6/' }] };
  const known = { begin: async (mode, work) => {
    assert.equal(mode, 'read only');
    return work(async fragments => fragments[0].includes('SELECT') ? [{ provider: 'steam', identity: '6' }] : []);
  } };
  assert.equal(await pickIgdbStorefrontCandidate(known, [{ ...igdb, id: 1, screenshots: [] }, alternate, igdb], 3, created), igdb);
  assert.equal(await pickIgdbStorefrontCandidate(known, [alternate, igdb, { ...igdb, id: 125 }], 3, created), null);
  const retry = {igdb:'123',steam:'2',slug:candidate.slug};
  const after = new Date('2026-12-05T00:00:00Z');
  const reconsider = (games,hint=retry,at=after) => pickIgdbStorefrontCandidate(known,games,7,at,null,hint);
  assert.equal(await reconsider([igdb]),igdb);
  assert.equal(await reconsider([igdb],retry,created),null);
  assert.equal(await reconsider([igdb,igdb]),null);
  assert.equal(await reconsider([alternate],{igdb:'124',steam:'6',slug:alternate.slug}),null);
  for(const patch of [{igdb:'321'},{steam:'22'},{slug:'other-edition'}])
    assert.equal(await reconsider([igdb],{...retry,...patch}),null);
});

test('missed releases only supply lookup IDs on future-only sweeps without a second request',async()=>{
  const {readIgdbStorefrontCohort,missedStorefrontRelease}=await import('./igdb-fallback.mjs');
  const hint={igdb:'123',steam:'2',slug:candidate.slug};
  const database=rows=>({begin:async(mode,fn)=>{
    assert.equal(mode,'read only');
    return fn(async ([query])=>{
      if(query.startsWith('SET LOCAL'))return [];
      assert.match(query,/NOT .*storefront_reservation/);
      assert.match(query,/slug_owner/);
      assert.match(query,/public.game_sources/);
      return rows;
    });
  }});
  for(const turn of [0,1,2,3,4,5,6,11,19,27]) assert.equal(await missedStorefrontRelease(null,turn),null);
  assert.equal(await missedStorefrontRelease(database([hint]),7),hint);
  const backlog=Array.from({length:7},(_,i)=>({igdb:String(i+1),steam:String(100+i),slug:'fixture-'+i}));
  const visited=[];
  for(const turn of [7,15,23,35,43,51,63])visited.push(await missedStorefrontRelease(database(backlog),turn));
  assert.deepEqual(visited,backlog);
  for(const key of Object.keys(hint))assert.equal(await missedStorefrontRelease(database([hint,{...hint,[key]:'9'}]),7),null);
  const now=Date.parse('2026-12-25T20:53:00Z');
  let calls=0;
  await readIgdbStorefrontCohort(async(endpoint,query)=>{
    calls++;
    assert.equal(endpoint,'games');
    assert.match(query,/\| id = 123\) & websites != null/);
    assert.match(query,/sort first_release_date asc; limit 40;/);
    return [];
  },now,7,null,hint);
  assert.equal(calls,1);
  await assert.rejects(readIgdbStorefrontCohort(assert.fail,now,7,null,{igdb:'123 | id = 4'}),/Invalid storefront retry/);
});

test("qualification reads current canonical, alias and provider ownership before producing a private proof", async () => {
  const sql = readOnly(false);
  const proof = await prepareIdentityEvidence(sql, candidate, record, rawg, steam, checks);
  assert.equal(proof.state, "qualified-private-proposal");
  assert.deepEqual(proof.mappings, [["rawg", "1"], ["steam", "2"], ["igdb", "3"]]);
  assert.match(proof.digest, /^[0-9a-f]{64}$/);
  assert.match(sql.executed.at(-1), /catalogue_mutation.slug_owner/);
  assert.match(sql.executed.at(-1), /public.game_sources/);
  const conflict = await prepareIdentityEvidence(readOnly(true), candidate, record, rawg, steam, checks);
  assert.equal(conflict, null);
  const chartMismatch = await prepareHostedDiscoveryIdentity(readOnly(false), { ...candidate, expectedSteamId: 3 }, {
    hasCapacity: () => true,
    readRawg: async path => path.endsWith("/stores") ? {
      count: 1, next: null, previous: null, results: [{ store_id: 1, url: "https://store.steampowered.com/app/2/" }],
    } : { ...rawg, name: candidate.title },
    readStore: () => assert.fail("A different app must not replace the chart candidate"),
  });
  assert.equal(chartMismatch, null);
});

test("a different edition, content-policy failure or stale proposed candidate stops qualification", async () => {
  const sql = readOnly(false);
  const wrongEdition = await prepareIdentityEvidence(sql, candidate, record, rawg,
    { ...steam, name: "Fixture New Game 2" }, checks);
  const disallowed = await prepareIdentityEvidence(sql, candidate, { ...record, tags: ["adults only"] },
    rawg, steam, checks);
  const adultOnly = await prepareIdentityEvidence(sql, candidate, record, rawg,
    { ...steam, content_descriptors: { ids: [3, 5] } }, checks);
  assert.equal(wrongEdition, null);
  assert.equal(disallowed, null);
  assert.equal(adultOnly, null);
  assert.deepEqual(sql.executed, []);
  const proposal = { state: "awaiting-identity-review", sourceFetchedAt: new Date(0).toISOString(), candidates: [candidate] };
  assert.equal(pickNewIdentityCandidate(proposal, candidate.slug, 10_000), candidate);
  assert.equal(pickNewIdentityCandidate(proposal, candidate.slug, 910_000), null);
});

test("a vanished RAWG record defers and a provider authorization failure propagates", async () => {
  const reads = readOnly(false);
  const resolveIdentity = status => prepareHostedDiscoveryIdentity(reads, candidate, {
    hasCapacity: () => true,
    readRawg: async () => { throw new RawgRequestError("Provider fixture", { status }); },
  });
  assert.equal(await resolveIdentity(404), null);
  await assert.rejects(resolveIdentity(403), { status: 403 });
  assert.deepEqual(reads.executed, []);
});

test("an exact Steam-chart referral fills a missing RAWG link only with corroborating identity", async () => {
  const observed = { ...candidate, expectedSteamId: 2 };
  const holds = [];
  const options = {
    hasCapacity: () => true,
    readRawg: async path => path.endsWith('/stores') ? { count: 0, next: null, previous: null, results: [] } : {
      ...rawg, name: candidate.title, released: candidate.releaseDate, developers: [{ name: 'Fixture Studio' }],
      background_image: 'https://media.rawg.io/media/games/fixture.jpg',
    },
    readStore: async () => ({ ...steam, developers: ['Fixture Studio'], content_descriptors: { ids: [] } }),
    onDeferred: reason => holds.push(reason),
  };
  assert.equal((await prepareHostedDiscoveryIdentity(readOnly(false), observed, options)).state, 'qualified-private-proposal');
  assert.equal(await prepareHostedDiscoveryIdentity(readOnly(false), candidate, options), null);
  assert.equal(await prepareHostedDiscoveryIdentity(readOnly(false), observed, {
    ...options, readStore: async () => ({ ...await options.readStore(), developers: ['Different Studio'] }),
  }), null);
  assert.equal(await prepareHostedDiscoveryIdentity(readOnly(false), observed, {
    ...options, readStore: async () => ({ ...await options.readStore(), release_date: { date: 'Dec 4, 2026' } }),
  }), null);
  assert.deepEqual(holds, ['missing-steam-link', 'developer-evidence', 'release-date-conflict']);
});

test("successive hosted slots give every current proposal a bounded qualification attempt", () => {
  const others = [
    { slug: "another-game", title: "Another Game", providerId: 2 },
    { slug: "third-game", title: "Third Game", providerId: 3 },
  ];
  const candidates = [candidate, { slug: "../invalid", title: "Invalid", providerId: 4 }, ...others];
  const window = 6 * 60 * 60_000;
  const slots = [candidate, ...others].map((_, index) => {
    const sourceFetchedAt = new Date(index * window).toISOString();
    const proposal = { state: "awaiting-identity-review", sourceFetchedAt, candidates };
    return pickNewIdentityCandidate(proposal, "already-published", index * window + 1_000);
  });
  assert.deepEqual(slots, [candidate, ...others]);
  const proposal = { state: "awaiting-identity-review", sourceFetchedAt: new Date(window).toISOString(), candidates };
  assert.equal(pickNewIdentityCandidate(proposal, candidate.slug, window + 1_000), candidate);
});

function upcomingGame(id) {
  return { id, name: `Fixture Game ${id}`, slug: `fixture-game-${id}`, tba: false, released: "2027-01-01",
    added: 100, ratings_count: 0, rating: 0, genres: [], tags: [], platforms: [] };
}

test("candidate windows scan the full upcoming feed and retain the pinned identity and supplemental lane", () => {
  const upcoming = Array.from({ length: 550 }, (_, index) => upcomingGame(index + 1));
  const supplemental = Array.from({ length: 24 }, (_, index) => upcomingGame(1001 + index));
  const seen = new Set();
  for (let slot = 0; slot < 6; slot++) {
    const { rows, windowIndex, windowCount } = discoveryCandidateWindow(upcoming, supplemental, slot, "fixture-game-550");
    assert.equal(windowIndex, slot);
    assert.equal(windowCount, 6);
    assert.equal(rows[0].id, 550);
    assert.ok(rows.length <= 120);
    assert.equal(rows.filter(row => row.supplemental).length, 24);
    rows.slice(1).filter(row => !row.supplemental).forEach(row => seen.add(row.id));
  }
  assert.equal(seen.size, 550);
});

test("a Steam-chart referral retains its independent mapping when Upcoming contains the same identity", () => {
  const upcoming = [upcomingGame(1), upcomingGame(2), { ...upcomingGame(3), slug: "fixture-game-1" }];
  const supplemental = [{ ...upcomingGame(1), expectedSteamId: 4084710 }];
  const { rows } = discoveryCandidateWindow(upcoming, supplemental, 0);
  assert.deepEqual(rows.map(row => row.id), [2, 1]);
  assert.equal(rows[1].expectedSteamId, 4084710);
  assert.equal(rows[1].supplemental, true);
});

test("bounded receipts move past existing identities, reserved aliases and the first twelve missing games", async () => {
  const upcoming = Array.from({ length: 200 }, (_, index) => upcomingGame(index + 1));
  const snapshot = { complete: true, count: upcoming.length, results: upcoming };
  const slotDuration = 6 * 60 * 60_000;
  const attempts = [];
  for (let turn = 0; turn < 20; turn++) {
    const slot = new Date(turn * 3 * slotDuration).toISOString();
    const sql = { async begin(mode, work) {
      assert.equal(mode, "read only");
      const query = async (fragments, ...args) => {
        const statement = fragments.join("?").trim();
        if (statement.startsWith("SET LOCAL")) return [];
        if (statement.startsWith("SELECT DISTINCT rawg_id")) {
          assert.equal(args[0].length, 95);
          return [{ rawg_id: 1 }];
        }
        if (statement.startsWith("SELECT slug FROM public.games")) {
          assert.match(statement, /catalogue_mutation.slug_owner/);
          return [{ slug: "fixture-game-2" }];
        }
        assert.match(statement, /discovery:rawg:upcoming:v1/);
        return [{ source_fetched_at: slot }];
      };
      query.json = value => value;
      return work(query);
    } };
    const proposal = await prepareCatalogueDiscovery(sql, snapshot, [], { slot });
    assert.equal(proposal.windowIndex, 0);
    assert.equal(proposal.candidates.length, 12);
    assert.ok(proposal.candidates.every(row => row.providerId > 2));
    attempts.push(pickNewIdentityCandidate(proposal, undefined, Date.parse(slot) + 1000).providerId);
  }
  assert.deepEqual(attempts, Array.from({ length: 20 }, (_, index) => index + 3));
});

test("the upcoming slot spends two RAWG requests and one Steam request on a private identity", async () => {
  const requested = [];
  const budget = providerBudgets["refresh-upcoming-snapshot"];
  const verify = await prepareHostedDiscoveryIdentity(readOnly(false), candidate, {
    hasCapacity: (url, count) => count <= (budget[getProvider(url)] ?? 0),
    readRawg: async path => {
      requested.push(path);
      return path.endsWith("/stores")
        ? { count: 1, next: null, previous: null, results: [{ store_id: 1, url: "https://store.steampowered.com/app/2/Fixture_New_Game/" }] }
        : { ...rawg, name: candidate.title, released: candidate.releaseDate, developers: [{ name: "Fixture Studio" }],
          background_image: "https://media.rawg.io/media/games/fixture.jpg" };
    },
    readStore: async id => { requested.push(id); return steam; },
  });
  assert.deepEqual(requested, ["/games/1", "/games/1/stores", 2]);
  assert.equal(verify.state, "qualified-private-proposal");
  assert.deepEqual(verify.mappings, [["rawg", "1"], ["steam", "2"]]);
  assert.equal(verify.record.igdb_id, null);

  await prepareHostedDiscoveryIdentity(readOnly(false), candidate, {
    hasCapacity: () => false, readRawg: () => assert.fail("A full budget may not attempt provider requests"),
  });
  const conflict = await prepareHostedDiscoveryIdentity(readOnly(false), candidate, {
    hasCapacity: () => true,
    readRawg: async path => path.endsWith("/stores") ? { count: 2, next: null, previous: null, results: [2, 3].map(id => ({ store_id: 1,
      url: `https://store.steampowered.com/app/${id}/` })) } : { ...rawg, name: candidate.title },
    readStore: () => assert.fail("An ambiguous Steam mapping may not be selected"),
  });
  assert.equal(conflict, null);
});

test("only the exact priority identity can be recovered across the UTC date change", async () => {
  const sql = { async begin(mode, work) {
    assert.equal(mode, "read only");
    return work(async (strings, ...params) => {
      const query = strings.join("?").trim();
      if (query.startsWith("SET LOCAL")) return [];
      assert.match(query, /interval '24 hours'/);
      assert.match(query, /LIMIT 6/);
      assert.match(query, /NOT EXISTS \(SELECT 1 FROM public.games g WHERE g.slug/);
      assert.match(query, /NOT EXISTS \(SELECT 1 FROM catalogue_mutation.slug_owner/);
      assert.deepEqual(params, [candidate.slug]);
      return [{ candidate }];
    });
  } };
  assert.equal(await readRecentDiscoveryCandidate(sql, candidate.slug), candidate);
  await assert.rejects(async () => readRecentDiscoveryCandidate(sql, "different-slug"), /different-slug/);
  assert.equal(await readRecentDiscoveryCandidate(sql, "../invalid"), null);
});

test("the reviewed Rayman edition fills an absent Steam link and rejects conflicting store evidence", async () => {
  const rayman = { slug: "rayman-legends-retold", title: "Rayman Legends Retold",
    providerId: 1018059, releaseDate: "2026-12-03", tba: false };
  const rawg = { id: rayman.providerId, slug: rayman.slug, name: rayman.title, released: rayman.releaseDate,
    developers: [{ name: "Fixture Studio" }] };
  const deps = {
    hasCapacity: () => true,
    readRawg: async path => path.endsWith("/stores") ? { count: 0, next: null, previous: null, results: [] } : rawg,
    readStore: async id => ({ steam_appid: id, type: "game", name: rayman.title,
      header_image: `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg` }),
  };
  const verified = await prepareHostedDiscoveryIdentity(readOnly(false), rayman, deps);
  assert.deepEqual(verified.mappings, [["rawg", "1018059"], ["steam", "4084710"]]);
  assert.equal(verified.record.steam_url, "https://store.steampowered.com/app/4084710/");
  assert.match(verified.record.header_image, /\/4084710\/header\.jpg$/);
  const foreignArtwork = await prepareHostedDiscoveryIdentity(readOnly(false), rayman, {
    ...deps, readStore: async id => ({ ...await deps.readStore(id),
      header_image: "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/242550/header.jpg" }),
  });
  assert.equal(foreignArtwork, null);
  const missingDeveloper = await prepareHostedDiscoveryIdentity(readOnly(false), rayman, {
    ...deps, readRawg: async path => path.endsWith("/stores") ? { count: 0, next: null, previous: null, results: [] } : { ...rawg, developers: [] },
  });
  assert.equal(missingDeveloper, null);
  const conflict = await prepareHostedDiscoveryIdentity(readOnly(false), rayman, {
    ...deps, readRawg: async path => path.endsWith("/stores") ? {
      count: 1, next: null, previous: null, results: [{ store_id: 1, url: "https://store.steampowered.com/app/242550/" }],
    } : rawg, readStore: () => assert.fail("Conflicting editions must be deferred"),
  });
  assert.equal(conflict, null);
});
test("missing Steam links require unique search, matching studio and full PC launch evidence", async () => {
  const released = { ...candidate, releaseDate: "2024-12-03" };
  const game = { ...steam, developers: ["Fixture Studio"], platforms: { windows: true },
    release_date: { coming_soon: false, date: "Dec 3, 2024" }, content_descriptors: { ids: [] },
    genres: [{ id: "25", description: "Adventure" }] };
  const hit = { id: 2, name: released.title };
  const options = {
    hasCapacity: () => true,
    readRawg: async path => path.endsWith("/stores") ? { count: 0, next: null, previous: null, results: [] } : {
      ...rawg, platforms: [{ platform: { name: "PC" } }], name: released.title, released: released.releaseDate,
      developers: [{ name: "Fixture Studio" }], background_image: "https://media.rawg.io/media/games/fixture.jpg",
    },
    searchStore: async () => ({ total: 1, items: [hit] }),
    readStore: async (id, extended) => { assert.equal(id, 2); assert.equal(extended, true); return game; },
  };
  const qualify = overrides => prepareHostedDiscoveryIdentity(readOnly(false), released, { ...options, ...overrides });
  assert.equal((await qualify({})).state, "qualified-private-proposal");
  for (const patch of [
    { type: "dlc" }, { steam_appid: 4 }, { developers: ["Other"] }, { genres: [{ id: "70" }] },
    { platforms: {} }, { release_date: { date: "Dec 2, 2024", coming_soon: false } },
    { release_date: { date: "Dec 3, 2024", coming_soon: true } }, { genres: undefined },
  ]) assert.equal(await qualify({ readStore: async () => ({ ...game, ...patch }) }), null);
  for (const items of [[hit], [hit, { ...hit, id: 3 }]]) {
    assert.equal(await qualify({ searchStore: async () => ({ total: 2, items }), readStore: assert.fail }), null);
  }
  assert.equal(await qualify({ hasCapacity: (origin, n) => !origin.includes("steam") || n < 2, searchStore: assert.fail }), null);
});
test("review includes unrated recent releases through UTC rollover without dropping future or TBA rows", () => {
  const releases = ["2026-12-03", "2026-12-04", "2026-12-31", "2027-01-02", "2027-02-03", null]
    .map((released, id) => ({ released, id, ratings_count: 0, tba: !released }));
  assert.deepEqual(discoveryReleaseWindow(releases, Date.parse("2027-01-02T23:59:59Z")).map(x => x.id), [3, 1, 4, 2, 5]);
});
test("successful independent IGDB and console slots cannot starve alternate RAWG windows", () => {
  const games = Array.from({ length: 160 }, (_, index) => upcomingGame(index + 1));
  const windows = Array.from({ length: 4 }, (_, day) => {
    const turn = 4 * day + 2;
    assert.equal(discoveryReviewTurn(turn, false), turn);
    const { windowIndex, qualificationTurn } = discoveryCandidateWindow(games, [], discoveryReviewTurn(turn, true));
    return [windowIndex, qualificationTurn];
  });
  assert.deepEqual(windows, [[0, 0], [1, 0], [0, 1], [1, 1]]);
});

test('daily recent games and rotating UTC windows cover 30 past and 45 upcoming days with one request per slot',async()=>{
  const {readIgdbStorefrontCohort}=await import('./igdb-fallback.mjs');
  const now=Date.parse('2027-01-01T23:30:00Z');
  const midnight=Date.parse('2027-01-01T00:00:00Z')/1000;
  const days=new Set();
  let calls=0;
  for(let turn=1;turn<28;turn+=2){
    await readIgdbStorefrontCohort(async(endpoint,body)=>{
      calls++;
      assert.equal(endpoint,'games');
      assert.match(body,/limit 40;/);
      const [,first,last]=body.match(/first_release_date >= (\d+)\s+& first_release_date < (\d+)/);
      if(turn%4===1) assert.deepEqual([+first,+last],[midnight-86400,midnight+86400]);
      for(let t=+first;t<+last;t+=86400) days.add((t-midnight)/86400);
      return [];
    },now,turn);
  }
  assert.equal(calls,14);
  assert.deepEqual([...days].sort((a,b)=>a-b),Array.from({length:75},(_,i)=>i-29));
});

test('soundtrack bundles cannot consume a new or retained discovery slot', async()=>{
  const now=Date.now();
  const bundles=[{...candidate,slug:'always-with-you-game-and-ost'},
    {...candidate,slug:'havencraft-game-and-soundtrack'},
    {...candidate,title:'Fixture Game + Original Soundtrack'}];
  const music={...candidate,slug:'the-soundtrack-game',title:'The Soundtrack Game'};
  const proposal={state:'awaiting-identity-review',sourceFetchedAt:new Date(now).toISOString(),candidates:[...bundles,music]};
  assert.equal(pickNewIdentityCandidate(proposal,bundles[0].slug,now),music);
  assert.equal(discoveryCandidateWindow(bundles,[],0).rows.length,0);
  for(const entry of bundles){
    let reason;
    assert.equal(await prepareHostedDiscoveryIdentity(null,entry,{
      hasCapacity:()=>assert.fail('unnecessary provider budget'),onDeferred:r=>reason=r
    }),null);
    assert.equal(reason,'soundtrack-bundle');
  }
});

test('Calendar reviews expire and leave every rolling window to ordinary storefront discovery', async () => {
  const { calendarReviewSlot } = await import('./qualified-discovery-identity.mjs');
  const { readIgdbStorefrontCohort } = await import('./igdb-fallback.mjs');
  const start = Date.parse('2026-12-23T08:53:00Z');
  for (let day = 0; day < 8; day++) {
    const now = start + day * 86400000;
    const review = calendarReviewSlot(now, now);
    assert.equal(review.day, day);
    assert.equal(calendarReviewSlot(now, now + 21600000), null);
    assert.equal(calendarReviewSlot(now + 43200000, now + 43200000), null);
  }
  assert.equal(calendarReviewSlot(start + 8 * 86400000, start + 8 * 86400000), null);
  assert.equal(calendarReviewSlot(NaN, start), null);
  const { ids } = calendarReviewSlot(start, start);
  let calls = 0;
  const read = games => readIgdbStorefrontCohort(async (endpoint, body) => {
    calls++;
    assert.equal(endpoint, 'games');
    assert.ok(body.includes('id = (' + ids.join(',') + '); limit 8;'));
    return games;
  }, start, undefined, ids);
  assert.deepEqual(await read([{ id: ids[0] }]), [{ id: ids[0] }]);
  assert.equal(calls, 1);
  await assert.rejects(read([{ id: 5 }]), /Invalid Calendar/);
  await assert.rejects(read([{ id: ids[0] }, { id: ids[0] }]), /Invalid Calendar/);
});

test('Calendar review uses fresh matching Steam links, dates, titles and ownership', async () => {
  const { calendarReviewSlot } = await import('./qualified-discovery-identity.mjs');
  const slot = Date.parse('2026-12-23T08:53:00Z');
  const fixture = (id, name, app, day) => {
    const date = Date.parse(day + 'T00:00:00Z') / 1000;
    return { id, name, slug: name.toLowerCase().replaceAll(' ', '-'), game_type: 0, summary: 'This is a dated storefront fixture.', first_release_date: date,
      release_dates: [{ date, date_format: { format: 'YYYYMMDD' }, status: { name: 'Full Release' } }],
      platforms: [{ name: 'PC (Microsoft Windows)' }], cover: { image_id: 'co123' },
      screenshots: [{ image_id: 'sc123', width: 1920, height: 1080 }],
      involved_companies: [{ developer: true, company: { name: 'Fixture Studio' } },
        { publisher: true, company: { name: 'Fixture Publisher' } }],
      websites: [{ url: 'https://store.steampowered.com/app/' + app + '/' }] };
  };
  const first = fixture(414347, 'Kaperfahrt', 4943150, '2026-12-01');
  const second = fixture(419732, 'Void Skirmisher', 1600110, '2026-12-02');
  const pick = (games, when = slot, owned = []) => pickIgdbStorefrontCandidate({
    begin: async (mode, work) => {
      assert.equal(mode, 'read only');
      return work(async () => owned);
    },
  }, games, Math.floor(when / 21600000), new Date(when), calendarReviewSlot(when, when));
  assert.equal(await pick([second, first]), first);
  assert.equal(await pick([first, second], slot + 86400000), second);
  assert.equal(await pick([first, second], slot, [{ provider: 'steam', identity: '4943150' }]), second);
  assert.equal(await pick([{ ...first, websites: second.websites }]), null);
  assert.equal(await pick([{ ...first, name: 'Other Edition' }]), null);
  assert.equal(await pick([fixture(414347, 'Kaperfahrt', 4943150, '2026-12-02')]), null);
  assert.equal(await pick([first, { ...second, websites: first.websites }]), null);
});
