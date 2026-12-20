import { GAME_CARD_COLUMNS_WITH_DESC } from '../../../src/lib/db/columns.ts';
import { projectBrowseCard, rankCatalogueCohort } from '../../../src/lib/services/catalogue-discovery-ranking.ts';
import { catalogueRankingTerms } from '../../../src/lib/services/catalogue-search-ranking.ts';
import { catalogueGenreDefinition, projectExploreRow } from '../../../src/lib/services/explore-projection.ts';
import { getDiscoveryCanonicalTitle } from '../../../src/lib/utils/discovery.ts';
import { getPublicCanonicalGroup } from '../../../src/lib/utils/publicCanonical.ts';
import { EXPLORE_GENRES, EXPLORE_PLATFORMS, normalizeExploreSort } from '../../../src/lib/utils/explore-filters.ts';
import { searchFacets } from './search-facets.mjs';
import { prepareQueryPack, searchOrder } from './prepare-query-pack.mjs';
import { prepareRankedBrowse } from './prepare-ranked-browse.mjs';
import { partitionQueries } from './partition-queries.mjs';

const fields=GAME_CARD_COLUMNS_WITH_DESC.split(',');

// The private publisher supplies only its verified public snapshot, including
// rows that take a SQL slot but later fail card eligibility. Never pass a raw
// provider dump or privileged table read. The caller verifies signatures.
export function buildPrivateQueries({source,issued,expires,games,orders,discoveryEvidence}) {
  const {generation,revision,epoch,certificateExpires,count}=source;
  if(!Number.isSafeInteger(epoch)||epoch<0||!Number.isSafeInteger(certificateExpires)||
     !/^[a-f0-9]{64}$/.test(revision)||expires>certificateExpires||games.length!==count)
    throw Error('Invalid public source');
  const search=games.map(input=>{
    if(input.is_adult===true || input.publicEligible!==true)throw Error('Unverified game');
    const row=Object.fromEntries(fields.map(key=>[key,input[key]]));
    const visible=rankCatalogueCohort([row],{query:'eligible',sort:'relevance'},false,issued).length>0;
    // Keep provider evidence for reviewed edition corrections in the mapper.
    // The search ranking tuple and the public response omit these identifiers.
    const cardRow={...row,rawg_id:input.rawg_id,igdb_id:input.igdb_id};
    return {row,card:visible?projectBrowseCard(cardRow,'relevance',issued):null,
      publicEligible:true,facets:searchFacets(input)};
  }).sort((a,b)=>searchOrder(a.row,b.row));
  const explore=orders.map(order=>{
    const {genre,platform,sort,fetchedAt,count,rows}=order;
    if(!['generation','revision','epoch'].every(k=>order[k]===source[k]) ||
       !Object.hasOwn(EXPLORE_GENRES,genre) || (platform!=='' && !EXPLORE_PLATFORMS.has(platform)) ||
       !sort || normalizeExploreSort('genre',sort)!==sort || !Number.isSafeInteger(order.validUntil) ||
       order.validUntil<expires)throw Error('Unverified genre order');
    return {genre,platform,sort,fetchedAt,count,definition:catalogueGenreDefinition,
      rows:rows.map(row=>projectExploreRow(row,issued))};
  });
  return partitionQueries({ranked:prepareRankedBrowse(games,search,discoveryEvidence),...prepareQueryPack({generation,issued,expires,search,explore,
    rankingTerms:catalogueRankingTerms,
    groupKeys:row=>[getDiscoveryCanonicalTitle(row.title),getPublicCanonicalGroup(row)]})});
}
