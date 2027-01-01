import { createHash } from 'node:crypto';
import { catalogueRows } from '../../../ops/catalogue/database/catalogue-d1.mjs';
import { parseDiscoveryBrowse } from '../../../ops/catalogue/edge/discovery-browse.mjs';
import { chartFields, companyKey } from '../utils/chart-filters.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keys = new Set(['sort','platform','year','genre','monetization','minReviews','mode','page','after','q',...chartFields]);
const pageSize = 24;

// Only consume a complete public snapshot after visibility and source verification.
// Keep the cache serializable and omit descriptions, provider data and artwork.
export function buildDiscoveryIndex(games, evidence, day, savedTypes = new Map(), weighted = false) {
  if (!games.length || !(evidence instanceof Map)) throw new Error('Missing discovery snapshot');
  const witnesses = new Set();
  const slugs = new Set();
  let skipped = 0;
  const rows = [];
  const sources = new Map(games.map(g=>[g.id,g]));
  const hash = createHash('sha256').update(JSON.stringify(['public-discovery-v1',day]));
  for (const { game, facets } of catalogueRows(games, [], evidence, { day, savedTypes, weighted })) {
    const [id,slug,,,,publisher,,card,source,fields] = game;
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid discovery identity');
    // One malformed address must not take down every chart, genre and studio.
    if (slugs.has(slug)) throw new Error('Invalid discovery identity');
    if (!/^[a-z0-9-]{1,100}$/.test(slug)) {
      console.warn('[Discovery] Skipped a game with an unusable address', id);
      if (++skipped > 25) throw new Error('Invalid discovery identity');
      continue;
    }
    slugs.add(slug);
    hash.update(JSON.stringify([source,facets]));
    const postings = [];
    for (const [kind,key,rank] of facets) {
      if (kind === 'discovery-ready') witnesses.add(key);
      else if (kind === 'chart' && !key.startsWith('verdict-250')) postings.push([kind,key,rank]);
      else if (['platform','genre','monetization','min-reviews','mode','year'].includes(kind)) postings.push([kind,key]);
    }
    rows.push({id,slug,publisher,year:JSON.parse(fields).year[0] ?? '',score:JSON.parse(card).verdict_score,postings});
  }
  const rankProof = Object.create(null);
  const leaders = [];
  if (weighted) {
    for (const row of rows) {
      const rank = row.postings.find(([kind,key])=>kind==='chart' && key==='highest-rated')?.[2];
      if(rank) {
        const g=sources.get(row.id);
        rankProof[row.id]=[rank,row.score,g.review_count];
        leaders.push({id:row.id,slug:row.slug,rank,platforms:(g.platforms??[]).map(p=>p==='Xbox Series S/X'?'Xbox Series X|S':p)});
      }
    }
    witnesses.add('weighted-v1');
  }
  return { revision:hash.digest('hex'), witnesses:[...witnesses], rows, ...(weighted && {rankProof,leaders:leaders.sort((a,b)=>a.rank-b.rank).slice(0,250)}) };
}

export function selectDiscoveryPage(index, params) {
  const req = parseDiscoveryBrowse(params);
  if (!req || req.chart === 'verdict-250' ||
      [...params.keys()].some(key => !keys.has(key) || params.getAll(key).length !== 1))
    throw new Error('Invalid discovery query');
  const {chart,mode,floor,filters,advanced,page} = req;
  for (const witness of [chart && chart+'-v2',mode && mode+'-v1',floor && 'review-counts-v1']) {
    if (witness && !index.witnesses.includes(witness)) throw new Error('Unverified discovery facet');
  }

  // D1 cursors refer to a different rank space. Only advance by one complete
  // local page within this exact snapshot, query, and continuation position.
  const cursor = offset => digest(['discovery-offset-v1',index.revision,filters,advanced,offset])+'.'+offset;
  const offset = (page-1)*pageSize;
  if (page > 1 && params.get('after') !== cursor(offset)) throw new Error('Stale discovery cursor');
  const matches = [];
  for (const row of index.rows) {
    if (advanced.fromYear && (!row.year || row.year < advanced.fromYear) ||
        advanced.toYear && (!row.year || row.year > advanced.toYear) ||
        advanced.minScore && !(row.score >= Number(advanced.minScore)) ||
        advanced.developer && advanced.publisher && row.publisher !== companyKey(advanced.publisher)) continue;
    let position;
    const matched = filters.every(([kind,...keys]) => {
      if (kind === 'genre' && keys.includes('adventure') &&
          ['rpg','strategy'].every(genre=>row.postings.some(([k,v])=>k==='genre'&&v===genre))) return false;
      const posting = row.postings.find(([k,v]) => kind === k && keys.includes(v));
      if (posting && kind === 'chart') position = posting[2];
      return Boolean(posting);
    });
    if (!chart && index.rankProof) {
      const proof = index.rankProof[row.id];
      if (!proof) continue;
      position = proof[0];
    }
    if (matched) matches.push({ id:row.id, slug:row.slug, position });
  }
  if (chart || index.rankProof) matches.sort((a,b) => a.position-b.position);
  if (offset && offset >= matches.length) throw new Error('Invalid discovery offset');
  const items = matches.slice(offset,offset+pageSize).map(({id,slug}) => ({id,slug}));
  const hasMore = matches.length > offset+pageSize;
  return { items, page, pageSize, total:items.length, totalIsExact:false, matchedCount:matches.length, hasMore,
    ...(page>2 && {previousCursor:cursor(offset-pageSize)}),
    ...(hasMore && {nextCursor:cursor(offset+pageSize)}) };
}
