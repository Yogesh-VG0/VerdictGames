import {parseSearchPageState, expandGameSearchAlias} from '../../../src/lib/search.ts';
import {rankCatalogueMatches, rankPreparedMatches} from '../../../src/lib/services/catalogue-search-ranking.ts';
import {preparedQueries} from './query-pack.mjs';
import {publicShell} from './public-shell.mjs';

// Bundle only with an immutable verified release. Unsupported queries keep the
// shell's existing routing, authentication and private response protections.
export function preparedApplication({release, application, pack, pin}) {
  const fallback=publicShell(release,application);
  if(!pack) return fallback;
  if(!pack.compact || release.kind || pack.generation!==release.generation ||
      pack.issued<release.issued || pack.expires>release.expires) throw Error('Query generation mismatch');
  return preparedQueries({
    pack,pin,fallback,rank:rankCatalogueMatches,rankPrepared:rankPreparedMatches,
    normalize(params) {
      const state=parseSearchPageState(params).games;
      return {...state,query:expandGameSearchAlias(state.query)};
    }
  });
}
