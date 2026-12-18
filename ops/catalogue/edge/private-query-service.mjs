import {parseSearchPageState,expandGameSearchAlias} from '../../../src/lib/search.ts';
import {rankCatalogueMatches,rankPreparedMatches} from '../../../src/lib/services/catalogue-search-ranking.ts';
import {preparedQueries} from './query-pack.mjs';

// A cache miss still goes through the pinned origin. Admission errors must
// stay terminal, including when the catalogue changes during a request.
export function privateQueryService(pack,pin) {
  return preparedQueries({pack,pin,rank:rankCatalogueMatches,rankPrepared:rankPreparedMatches,
    normalize(params) {
      const state=parseSearchPageState(params).games;
      return {...state,query:expandGameSearchAlias(state.query)};
    },
    fallback:{fetch(request,env){return env.APP.fetch(request);}}
  });
}
