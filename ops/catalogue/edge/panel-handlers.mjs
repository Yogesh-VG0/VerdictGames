import {publicLists} from './public-lists.mjs';
import {listFilters} from '../../../src/lib/api/list-filters.ts';
import {readListSummaries} from '../../../src/lib/services/lists.ts';
import {getPublicSupabase} from './panel-public.mjs';
import {gamePanels} from './game-panels.mjs';
import {signedOrigin} from './signed-origin.mjs';
import {GET as reviews} from '../../../src/app/api/games/[slug]/reviews/route.ts';
import {GET as steam} from '../../../src/app/api/games/[slug]/steam-reviews/route.ts';
import {GET as editorial} from '../../../src/app/api/games/[slug]/editorial/route.ts';
import {GET as achievements} from '../../../src/app/api/games/[slug]/achievements/route.ts';
import {GET as news} from '../../../src/app/api/games/[slug]/news/route.ts';
import {GET as requirements} from '../../../src/app/api/games/[slug]/system-requirements/route.ts';
import {GET as related} from '../../../src/app/api/games/[slug]/related/route.ts';

export function panelOrigin(manifest,application){
  const signed=signedOrigin(manifest,application);
  // Paths are compiled from the exact release's verified API asset receipt.
  const lists=publicLists(manifest,signed,listFilters,(page,owner,kind,visible)=>
    readListSummaries(getPublicSupabase(),page,owner,false,kind,visible,{
      generation:manifest.generation,snapshot:manifest.managedOverview}));
  const prepared=new Set(manifest.gameApi);
  const handlers={reviews,editorial,news,achievements,related,'steam-reviews':steam,'system-requirements':requirements};
  return {fetch(req,env,ctx){
    const path=new URL(req.url).pathname;
    if(path==='/api/lists')return lists(req,env,ctx);
    if(prepared.has(path)||(prepared.size&&path.endsWith('/related')))return signed.fetch(req,env,ctx);
    return gamePanels(probe=>signed.fetch(probe,env,ctx),handlers,signed).fetch(req,env,ctx);
  }};
}
