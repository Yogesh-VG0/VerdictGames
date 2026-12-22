import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchGamesState } from "@/lib/search";
import { readVerdictRanks, applyPublishedIgdb, applyPublishedSteamCover, canRefreshPublishedIgdb, readEdgePreparedBrowse, readLatestPlayerActivity,
  readPreparedComparison, readPublicationProjection, readPublishedGameIgdb, usesEdgePreparedBrowse } from "./edge-prepared-browse";

const state: SearchGamesState = { query: "", genre: "", year: "", platform: "All", monetization: "All", sort: "relevance", page: 1 };
const data = { page: 1, pageSize: 25, total: 1, totalIsExact: true, hasMore: false,
  items: [{ id: "3d1931b3-14bf-4c68-8c77-207b819bc4b2", slug: "hades" }] };
const answer = (result: unknown = data, generation = "a".repeat(64)) => Response.json({ success: true, data: result }, {
  headers: { "Cache-Control": "private, no-store", "X-Verdict-Catalogue-Generation": generation },
});

describe("the staged server-only Browse scope", () => {
  beforeEach(() => {
    vi.stubEnv("VERDICT_EDGE_BROWSE_ENABLED", "true");
    vi.stubEnv("VERDICT_EDGE_BROWSE_EXPIRES_AT", "2099-01-01T00:00:00Z");
    vi.stubEnv("VERDICT_EDGE_BROWSE_ORIGIN", "https://browse.account.workers.dev");
    vi.stubEnv("VERDICT_EDGE_BROWSE_KEY", "b".repeat(64));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('retains absolute positions and rejects mixed ranking generations', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    let change = false;
    vi.stubGlobal('fetch', async (url: URL) => {
      expect(url.searchParams.get('platform')).toBe('Nintendo Switch 2');
      const page = Number(url.searchParams.get('page'));
      const items = Array.from({ length: page === 1 ? 20 : 3 }, (_, i) => {
        const rank = 2 * ((page - 1) * 20 + i + 1);
        return { id: data.items[0].id.slice(0,-2) + String(rank).padStart(2,'0'), slug: 'game-' + rank, rank };
      });
      const result = answer({page, pageSize:20, total:23, totalIsExact:true, hasMore:page === 1, items},
        (change && page === 2 ? 'f' : 'a').repeat(64));
      result.headers.set('x-verdict-catalogue-certificate','c'.repeat(64));
      result.headers.set('x-verdict-catalogue-expires',String(Date.now()+60000));
      return result;
    });
    const result = await readVerdictRanks('Nintendo Switch 2',1,40);
    expect(result.items).toHaveLength(23);
    expect(result.items.at(-1)?.rank).toBe(46);
    expect((await readVerdictRanks('Nintendo Switch 2',2,15)).items[0].rank).toBe(32);
    change = true;
    await expect(readVerdictRanks('Nintendo Switch 2',1,40)).rejects.toThrow('lease');
  });

  it('uses reserved admission only with a separate publisher proof and the exact registered scope', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    const proof = 'e'.repeat(64);
    const scope = { candidate: 'a'.repeat(64), active: 'b'.repeat(64), successor: 'c'.repeat(64), certificate: 'c'.repeat(64) };
    vi.stubEnv('VERDICT_EDGE_PUBLICATION_PROOF', proof);
    const headers = new Headers({ 'x-verdict-publication-projection': Object.values(scope).join('.') });
    expect(() => readPublicationProjection(headers)).toThrow('Invalid publication projection');
    headers.set('authorization', 'Bearer ' + 'b'.repeat(64));
    expect(() => readPublicationProjection(headers)).toThrow('Invalid publication projection');
    headers.set('authorization', 'Bearer ' + proof);
    headers.set('origin', 'https://www.verdict.games');
    expect(() => readPublicationProjection(headers)).toThrow('Invalid publication projection');
    headers.delete('origin');
    const publication = readPublicationProjection(headers);
    expect(publication).toEqual(scope);

    const item = data.items[0];
    const send = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.pathname).toBe('/api/internal/publication-projection');
      expect(Object.fromEntries(url.searchParams)).toEqual({ ...scope, slug: item.slug });
      expect(init.headers).toEqual({ Authorization: 'Bearer ' + proof });
      const response = answer({ game1: item, game2: item });
      response.headers.set('x-verdict-catalogue-certificate', scope.successor);
      response.headers.set('x-verdict-catalogue-expires', String(Date.now() + 60_000));
      return response;
    });
    vi.stubGlobal('fetch', send);
    expect(await readPreparedComparison(item.slug, 'different', publication)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(await readPreparedComparison(item.slug, item.slug, publication)).toMatchObject({ certificate: scope.successor });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("admits only the unfiltered prepared sorts and trusts the secured current generation", async () => {
    const send = vi.fn(async () => answer());
    vi.stubGlobal("fetch", send);
    expect(await readEdgePreparedBrowse(state)).toEqual({ ...data, expiresAt: Date.parse('2099-01-01T00:00:00Z') });
    expect(usesEdgePreparedBrowse({ ...state, sort: "recently-added" })).toBe(true);
    expect(await readEdgePreparedBrowse({ ...state, query: "Hades" })).toBeNull();
    expect(await readEdgePreparedBrowse({ ...state, sort: "trending" })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual([expect.any(URL), expect.objectContaining({
      cache: "no-store", redirect: "error", headers: { Authorization: `Bearer ${"b".repeat(64)}` },
    })]);
  });

  it('binds both Compare slots and detail readback to the reserved pair', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    const proof = 'e'.repeat(64);
    const candidate = 'a'.repeat(64), active = 'b'.repeat(64), successor = 'c'.repeat(64);
    const first = data.items[0], second = { id: 'b5cddf54-e0b5-4476-839e-c4b6a61b5836', slug: 'hades-ii' };
    const header = [candidate, active, successor, successor, first.slug, first.id, second.slug, second.id].join('.');
    vi.stubEnv('VERDICT_EDGE_PUBLICATION_PROOF', proof);
    const scope = readPublicationProjection(new Headers({
      'x-verdict-publication-projection': header, authorization: 'Bearer ' + proof,
    }));
    const send = vi.fn(async (url: URL) => {
      expect(Object.fromEntries(url.searchParams)).toEqual({ candidate, active, successor, certificate: successor,
        slug: first.slug, peer: second.slug, ids: first.id + ',' + second.id });
      const response = answer({ game1: first, game2: second });
      response.headers.set('x-verdict-catalogue-certificate', successor);
      response.headers.set('x-verdict-catalogue-expires', String(Date.now() + 60_000));
      return response;
    });
    vi.stubGlobal('fetch', send);
    expect(await readPreparedComparison(second.slug, first.slug, scope)).toBeNull();
    expect(await readPreparedComparison('unrelated', 'unrelated', scope)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(await readPreparedComparison(first.slug, second.slug, scope)).toMatchObject({ ids: [first.id, second.id] });
    expect(await readPreparedComparison(second.slug, second.slug, scope)).toMatchObject({ ids: [second.id, second.id] });
  });

  it("falls back for incomplete pages, missing generation and provider failure", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(answer({ ...data, total: 28 }))
      .mockResolvedValueOnce(answer(data, ""))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", send);
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
  });

  it('does not consult legacy FTS for a monetization-filtered query', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    const send = vi.fn(async () => answer());
    vi.stubGlobal('fetch', send);
    await expect(readEdgePreparedBrowse({ ...state, query: 'Poly Bridge', monetization: 'Paid' })).resolves.toBeNull();
    await expect(readEdgePreparedBrowse({ ...state, query: 'Poly Bridge', monetization: 'Free' })).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts a rolling generation after the original deployment's deadline", async () => {
    vi.stubEnv("VERDICT_EDGE_BROWSE_EXPIRES_AT", "2020-01-01T00:00:00Z");
    const expiry = Date.now() + 60_000;
    const leased = answer();
    leased.headers.set('x-verdict-catalogue-certificate', 'd'.repeat(64));
    leased.headers.set('x-verdict-catalogue-expires', String(expiry));
    const expired = answer();
    expired.headers.set('x-verdict-catalogue-certificate', 'd'.repeat(64));
    expired.headers.set('x-verdict-catalogue-expires', String(Date.now() - 1_000));
    const send = vi.fn().mockResolvedValueOnce(answer()).mockResolvedValueOnce(leased).mockResolvedValueOnce(expired);
    vi.stubGlobal("fetch", send);
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    await expect(readEdgePreparedBrowse(state)).resolves.toEqual({ ...data, expiresAt: expiry });
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
  });

  it('uses the same exact published rating for detail and Search without replacing user or editorial scores', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    const row = { ...data.items[0], igdb_id: 124, igdb_rating: 82, critic_score: 82,
      rawg_metacritic: null, score_source: 'steam' as const,
      last_enriched_at: new Date(Date.now() - 10_000).toISOString(), verdict_score: 84, user_score: 87 };
    const publishedIgdb = { id: 124, rating: 81, observedAt: Date.now() - 2000 };
    expect(canRefreshPublishedIgdb(row)).toBe(true);
    expect(canRefreshPublishedIgdb({ ...row, rawg_metacritic: 84 })).toBe(false);
    const item = { ...data.items[0], publishedIgdb };
    const leased = (result: unknown) => {
      const response = answer(result);
      response.headers.set('x-verdict-catalogue-certificate', 'd'.repeat(64));
      response.headers.set('x-verdict-catalogue-expires', String(Date.now() + 60_000));
      return response;
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(leased({ game1: item, game2: item }))
      .mockResolvedValueOnce(leased({ ...data, items: [item] })));
    const corrected = { ...row, igdb_rating: 81, critic_score: 81 };
    expect(await readPublishedGameIgdb(row)).toEqual(corrected);
    const search = await readEdgePreparedBrowse({ ...state, query: 'hades' });
    expect(applyPublishedIgdb(row, search?.items[0]?.publishedIgdb)).toEqual(corrected);
    expect(applyPublishedIgdb({ ...row, critic_score: 91 }, publishedIgdb).critic_score).toBe(91);
    expect(applyPublishedIgdb({ ...row, igdb_id: 200 }, publishedIgdb).igdb_rating).toBe(82);
  });

  it('applies the leased Search cover only to the exact Steam mapping and incumbent artwork', async () => {
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    const observedAt = Date.now() - 2000;
    const row = { steam_app_id: 1145360, last_enriched_at: new Date(observedAt - 1000).toISOString(),
      is_featured_manual: false, cover_image: 'https://media.rawg.io/media/games/abc/example.jpg' };
    const publishedCover = { id: row.steam_app_id, observedAt,
      value: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145360/library_600x900_2x.jpg' };
    const items = [{ ...data.items[0], publishedCover }];
    const leased = (next = items) => {
      const response = answer({ ...data, items: next });
      response.headers.set('x-verdict-catalogue-certificate', 'd'.repeat(64));
      response.headers.set('x-verdict-catalogue-expires', String(Date.now() + 60_000));
      return response;
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(leased()).mockResolvedValueOnce(answer({ ...data, items }))
      .mockResolvedValueOnce(leased([{ ...items[0], publishedCover: { ...publishedCover, id: 1 } }])));
    const search = await readEdgePreparedBrowse({ ...state, query: 'hades' });
    const cover = search?.items[0]?.publishedCover;
    expect(cover).toEqual(publishedCover);
    expect(applyPublishedSteamCover(row, cover).cover_image).toBe(publishedCover.value);
    expect(applyPublishedSteamCover({ ...row, steam_app_id: 4 }, cover).cover_image).toBe(row.cover_image);
    expect(applyPublishedSteamCover({ ...row, is_featured_manual: true }, cover).cover_image).toBe(row.cover_image);
    expect(applyPublishedSteamCover({ ...row, last_enriched_at: new Date(observedAt).toISOString() }, cover).cover_image).toBe(row.cover_image);
    expect((await readEdgePreparedBrowse(state))?.items[0]?.publishedCover).toBeUndefined();
    expect((await readEdgePreparedBrowse(state))?.items[0]?.publishedCover).toBeUndefined();
  });

  it('accepts confirmed zeroes only for the exact fresh mapped game, and keeps newer incumbent data', async () => {
    vi.stubEnv('VERDICT_EDGE_PLAYER_ACTIVITY_ENABLED', 'true');
    const game = { ...data.items[0], steamAppId: 42, playersUpdatedAt: new Date(Date.now() - 120_000).toISOString() };
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    const sample = { id: game.id, slug: game.slug, steamAppId: game.steamAppId, count: 0, observedAt };
    const leased = (fields: typeof sample) => {
      const reply = answer(fields);
      reply.headers.set('X-Verdict-Catalogue-Certificate', 'd'.repeat(64));
      reply.headers.set('X-Verdict-Catalogue-Expires', String(Date.now() + 60_000));
      return reply;
    };
    const send = vi.fn().mockResolvedValueOnce(leased(sample)).mockResolvedValueOnce(leased({ ...sample, steamAppId: 41 }))
      .mockResolvedValueOnce(leased(sample)).mockResolvedValueOnce(leased({ ...sample, observedAt: new Date(Date.now() - 9 * 3_600_000).toISOString() }));
    vi.stubGlobal('fetch', send);
    expect(await readLatestPlayerActivity(game)).toEqual({ currentPlayers: 0, playersUpdatedAt: observedAt });
    expect(await readLatestPlayerActivity(game)).toBeNull();
    expect(await readLatestPlayerActivity({ ...game, playersUpdatedAt: new Date().toISOString() })).toBeNull();
    expect(await readLatestPlayerActivity({ ...game, playersUpdatedAt: undefined })).toBeNull();
  });
});

it('the Vercel renderer cannot inherit a stale prepared catalogue or player route',async()=>{
  const {usesIndexedCatalogue}=await import('./edge-prepared-browse');
  try {
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('VERDICT_VERIFIED_HOME','1');
    vi.stubEnv('VERDICT_EDGE_BROWSE_ENABLED','true');
    vi.stubEnv('VERDICT_EDGE_PLAYER_ACTIVITY_ENABLED','true');
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED','true');
    vi.stubEnv('VERDICT_EDGE_BROWSE_ORIGIN','https://browse.account.workers.dev');
    expect(usesIndexedCatalogue()).toBe(false);
    expect(usesEdgePreparedBrowse(state)).toBe(false);
    expect(usesEdgePreparedBrowse({...state,query:'hades'})).toBe(false);
    expect(await readLatestPlayerActivity({...data.items[0],steamAppId:1145360,playersUpdatedAt:undefined})).toBeNull();
  } finally {vi.unstubAllEnvs();}
});
