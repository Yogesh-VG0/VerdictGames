import { beforeEach, describe, expect, it, vi } from 'vitest';
const fetchReviews = vi.hoisted(() => vi.fn());
vi.mock('./external/steam-reviews-api.mjs', () => ({ fetchSteamReviews: fetchReviews }));
import { refreshReviewBatch } from '../../scripts/refresh-steam-reviews.mjs';

describe('Steam review maintenance backpressure', () => {
  beforeEach(() => fetchReviews.mockReset().mockResolvedValue({ reviews: [], query_summary: { total_reviews: 0 } }));

  it.each(['57014', 'ECHECKOUTTIMEOUT'])('stops without failure-marker writes or another game after %s', async code => {
    const failure = Object.assign(new Error('Controlled resource exhaustion'), { code });
    const sql = Object.assign(vi.fn().mockResolvedValue([
      { id: 'local-first', steam_app_id: 1 }, { id: 'local-second', steam_app_id: 2 },
    ]), { begin: vi.fn().mockRejectedValue(failure) });
    await expect(refreshReviewBatch(sql, { limit: 2, pauseMs: 0 })).rejects.toBe(failure);
    expect(sql).toHaveBeenCalledTimes(1);
    expect(sql.begin).toHaveBeenCalledTimes(1);
  });

  it.each([
    { reviews: [], query_summary: { total_reviews: 20 } },
    { reviews: [{ review: 'missing an identity' }], query_summary: { total_reviews: 20 } },
  ])('retains the previous review set on an incomplete provider payload', async payload => {
    fetchReviews.mockResolvedValueOnce(payload);
    const sql = Object.assign(vi.fn().mockResolvedValueOnce([{ id: 'local-first', steam_app_id: 1 }]), { begin: vi.fn() });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await refreshReviewBatch(sql, { pauseMs: 0 })).toMatchObject({ failed: 1, deletedReviews: 0, writtenReviews: 0 });
      expect(sql).toHaveBeenCalledTimes(2); // due read and failure marker only
      expect(sql.begin).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});

const review = { recommendationid:'1234', review:'Original review', language:'english', voted_up:false };
const game = { id:'owner', slug:'new-title', steam_app_id:777 };
function fixture(conflict:string) {
  const writes:string[]=[];
  const sql = Object.assign(vi.fn((parts:TemplateStringsArray) => {
    if (!parts.raw) return [];
    const text=parts.join('?').trim();
    if (text.startsWith('SELECT g.id,') || text.startsWith('SELECT id, slug, steam_app_id')) return [game];
    if (text.startsWith('SELECT (c.ordinal-1)')) {
      expect(text).toContain('s.next_attempt_at<=now()');
      return [{idx:0}];
    }
    if (text.startsWith('SELECT c.id')) {
      expect(text.match(/LIMIT 2/g)).toHaveLength(2);
      expect(text).toContain('public.game_sources');
      expect(text).toContain('public.games');
      return conflict==='known-shared'?[]:[{id:game.id}];
    }
    if (text.startsWith('SELECT id,slug')) {
      expect(text).toContain('FOR SHARE');
      if(conflict==='remapped')return [];
      return conflict==='shared'?[game,{...game,id:'game2'}]:[game];
    }
    if(text.startsWith('SELECT game_id FROM public.game_sources')){
      expect(text).toContain('FOR SHARE');
      return conflict==='missing'?[]:[{game_id:conflict==='wrong-owner'?'rival':'owner'}];
    }
    if(text.startsWith('SELECT id FROM public.games'))return [game];
    if(text.startsWith('SELECT 1 FROM public.steam_reviews'))return conflict==='old-cache'?[{}]:[];
    if(/^(DELETE|INSERT|UPDATE)/.test(text)){
      writes.push(text);
      return {count:text.startsWith('INSERT')?1:0};
    }
    return [];
  }),{begin:vi.fn((...args:unknown[])=> (args.at(-1) as (tx:unknown)=>Promise<unknown>)(sql))});
  return {sql,writes};
}

describe.each([true,false])('Steam identity guard hosted=%s',hosted=>{
  beforeEach(()=>fetchReviews.mockReset().mockResolvedValue({reviews:[review],query_summary:{total_reviews:1}}));
  it.each(['shared','remapped','wrong-owner','missing','old-cache'])('refuses %s after provider read',async conflict=>{
    const {sql,writes}=fixture(conflict);
    expect(await refreshReviewBatch(sql,{hosted,pauseMs:0})).toMatchObject({refreshed:0,deferred:1,failed:0});
    expect(fetchReviews).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  });
  it('separates empty observations from stored excerpts',async()=>{
    fetchReviews.mockResolvedValueOnce({reviews:[],query_summary:{total_reviews:0}});
    const {sql,writes}=fixture('none');
    const stats=await refreshReviewBatch(sql,{hosted,pauseMs:0});
    expect(stats).toMatchObject({scanned:1,refreshed:0,writtenReviews:0,emptyResponses:1});
    expect(stats).not.toHaveProperty('lastRefresh');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('steam_review_refresh_state');
  });
  it('allows a single exact owner and matching claim',async()=>{
    const {sql,writes}=fixture('none');
    expect(await refreshReviewBatch(sql,{hosted,pauseMs:0})).toMatchObject({refreshed:1,writtenReviews:1});
    expect(writes).toHaveLength(3);
  });
  it.each([
    [{...review,voted_up:'false'}],[{...review,appid:778}],[{...review,review:' '}],
    [{...review,recommendationid:'fake'}],[{...review,votes_up:-1}],[{...review,language:'spanish'}],
    [{...review,weighted_vote_score:'NaN'}],[review,review],
  ].map(reviews=>({reviews})))('rejects malformed and conflicting reviews before cache mutation',async({reviews})=>{
    fetchReviews.mockResolvedValueOnce({reviews,query_summary:{total_reviews:reviews.length}});
    const {sql,writes}=fixture('none');
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      expect(await refreshReviewBatch(sql,{hosted,pauseMs:0})).toMatchObject({failed:1,refreshed:0});
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain('steam_review_refresh_state');
    } finally {warning.mockRestore();}
  });
});

it('does not spend the hosted probe on a known shared listing',async()=>{
  fetchReviews.mockReset();
  const {sql,writes}=fixture('known-shared');
  expect(await refreshReviewBatch(sql,{hosted:true,pauseMs:0})).toMatchObject({scanned:0,refreshed:0});
  expect(fetchReviews).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
