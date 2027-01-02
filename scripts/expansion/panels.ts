// Offline maintenance producer. Requires fresh eligibility, capacity and ownership
// again inside the caller's guarded compare-and-swap transaction.
import {MissingAchievementSchema,getSteamNews,getSteamAchievementPage,extractSystemRequirements,getSteamAppDetails} from '../../src/lib/external/steam';
import {steamPanelApp} from '../../src/lib/services/steam-panel';
import {keyFor,validateSnapshot} from '../../src/lib/services/panel-snapshot';
import {withdrawnCatalogueFallback} from '../../src/lib/catalogue-withdrawal-fallback';

import {sameEdition} from '../../src/lib/external/igdb-edition.mjs';
import {hasSteamAdultOnlyDescriptor,isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
type Listing={id:string;title?:string;slug:string;app:number;revision:string;public:boolean;verified:boolean;adult:boolean};
export async function preparePanel(g:Listing, reserve:(n:number)=>boolean,appRead=getSteamAppDetails,previous?:unknown){
 if(!g.public||!g.verified||g.adult!==false||!g.revision||withdrawnCatalogueFallback('/game/'+g.slug)||
    steamPanelApp({id:g.id,slug:g.slug,steamAppId:g.app})!==g.app||!reserve(4))throw Error('invalid publication or allowance');
 const app=await appRead(g.app,true);
 if(!app||app.steam_appid!==g.app||app.type!=='game'||hasSteamAdultOnlyDescriptor(app,g.app)||
    (g.title!==undefined&&(!sameEdition(g.title,app)||!isPublicContentAllowed({
      title:app.name,description:app.short_description,steam_app_id:g.app
    }))))throw Error('wrong app');
 const news=await getSteamNews(g.app,20,600);
 // Some legitimate games have no schema. Do not represent an unavailable
 // schema as zero achievements, or replace a previously verified payload.
 let achievements;
 try { achievements=await getSteamAchievementPage(g.app,100,true); }
 catch(error) {
   if (!(error instanceof MissingAchievementSchema)) throw error;
   if(previous!==undefined && validateSnapshot(previous,g.id,g.slug,g.app,Date.now()).fields.achievements!==null)
     throw Error('preserve last good achievements');
   achievements=null;
 }
 const at=Date.now();
 const snapshot=validateSnapshot({version:1,source:'steam',id:g.id,slug:g.slug,app:g.app,at,
   ...(achievements===null?{achievementStatus:'unavailable'}:{}),
   fields:{requirements:extractSystemRequirements(app)??null,news,achievements}},g.id,g.slug,g.app,at);
 if(Buffer.byteLength(JSON.stringify(snapshot))>29000)throw Error('preserve last good projection');
 return {key:keyFor(g.id,g.app),revision:g.revision,payload:snapshot};
}