import {getGXCalendar, getGXDeals, getGXHighlights, getGXNewsFeed, getGXPopularNews,
  getGXTopGames, getGXTopLiked, isGXTopLikedGame} from './gxcorner';
import {gxFetchCalendarMonthSnapshot, writeGXFeedSnapshot} from './gx-cache';
import {isGameFeed} from '@/lib/services/gx-feeds';
import {getCalendarMonthKey} from '@/lib/utils/gx-calendar';
import {boundedHomepageRead} from '@/lib/services/homepage-budget';

const jobs = {
  news_feed:getGXNewsFeed, news_popular:getGXPopularNews, deals:getGXDeals,
  highlights:getGXHighlights, top_liked:getGXTopLiked, top_games:getGXTopGames,
  calendar:getGXCalendar,
};

type Key = keyof typeof jobs;

// Scheduled use only. The caller supplies a durable exclusive slot and quota
// reservation. Never mint a receipt for a cache hit or a failed persistence.
export async function collectGXSnapshot(key:Key,reserve:(key:Key)=>Promise<boolean>, now=new Date()){
  if (!Object.hasOwn(jobs,key) || !Number.isFinite(now.getTime()) || await reserve(key)!==true)
    throw Error('No approved GX slot');
  if (key==='calendar') {
    const rows = await boundedHomepageRead(3500,getGXCalendar);
    if (!Array.isArray(rows) || !rows.length) throw Error('Empty Calendar');
    const stored:string[]=[];
    for(let i=0;i<12;i++){
      const month=getCalendarMonthKey(new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+i,1)));
      if(!rows.some(r=>r.release?.startsWith(month+'-'))) continue;
      const result=await gxFetchCalendarMonthSnapshot(month,async()=>rows,true);
      if(result.source==='live')stored.push(month);
      else throw Error('Calendar publication incomplete');
    }
    if(!stored.length)throw Error('No covered Calendar month');
    return {key,stored};
  }
  const data:unknown = await boundedHomepageRead<unknown>(3500,jobs[key]);
  if(!Array.isArray(data) || !data.length ||
    ((key==='deals'||key==='top_games')&&!isGameFeed(data)) ||
    (key==='top_liked'&&!data.every(isGXTopLikedGame)) ||
    (key==='highlights'&&!data.every(x=>typeof x?.title==='string'&&x.title.trim())) ||
    (key.startsWith('news_')&&!data.every(x=>x?.article_id && typeof x.title==='string' && x.title.trim())))
    throw Error('Unusable feed');
  const fetchedAt=new Date().toISOString();
  if (!await writeGXFeedSnapshot(key,data,fetchedAt))throw Error('Feed publication incomplete');
  return {key,fetchedAt,count:data.length};
}
