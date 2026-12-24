import {expect,it} from 'vitest';
import {chartPostings} from '../../../ops/catalogue/database/discovery-charts.mjs';

it('preserves the historical CS:GO record outside the current Most Reviewed cohort',()=>{
  const row={title:'Counter-Strike 2',slug:'counter-strike-2',id:'b1488368-10a4-424c-b04b-02b045e9071e',
    release_status:'released',release_date:'2023-09-27',steam_app_id:730,steam_total_count:10008127,
    review_count:10008127,score_source:'steam',verdict_score:88,cover_image:'cover',explore_primary_safe:true};
  const historical={...row,title:'Counter-Strike: Global Offensive',slug:'counter-strike-global-offensive',
    id:'3385982b-2dc8-4814-a08f-c3171b6f5454',release_date:'2012-08-21',steam_total_count:9471539,review_count:9471539};
  const ranks=chartPostings([row,historical],{day:'2026-12-23'});
  const inChart=(id:string)=>ranks.get(id)?.some(([,key]:unknown[])=>key==='most-reviewed')??false;
  expect(inChart(row.id)).toBe(true);
  expect(inChart(historical.id)).toBe(false);
  expect(historical.review_count).toBe(9471539);
});
