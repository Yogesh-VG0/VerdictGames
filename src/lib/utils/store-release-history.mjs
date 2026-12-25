// Reviewed Steam milestones. Keep storefront days separate from worldwide
// announcements, and do not infer launches from the passage of a target date.
export const storeReleases = [
  { id:'0cc4b64d-b705-4e87-92e5-e8dd03ba8e9b', slug:'7-days-to-die', app:251570, rawg:2255,
    early:'2013-12-13', previous:'2013-12-13', full:'2024-07-25', observedAt:'2026-12-23T17:16:00Z' },
  { id:'48d8801b-5a27-4be3-abe5-18242f8501ef', slug:'dayz', app:221100, rawg:9811,
    early:'2013-12-16', previous:'2013-12-16', full:'2018-12-13',
    publisher:'https://dayz.com/article/general/dayz-1-0' },
  // The stored August 1 day precedes the store's Early Access day.
  { id:'84b47c7c-6ef0-4afd-8e52-30f73259f080', slug:'scum', app:513710, rawg:15268,
    early:'2018-08-29', previous:'2018-08-01', full:'2025-06-17', observedAt:'2026-12-25T19:20:00Z' },
  { id:'8fbf1298-d436-45b8-8d36-25dfe12a6da9', slug:'rimworld', app:294100, rawg:12130,
    early:'2016-07-15', previous:'2016-07-15', full:'2018-10-17',
    publisher:'https://ludeon.com/blog/2016/06/steam-release-on-july-15/' },
  { id:'4e664f55-a210-440a-aead-f391f6008832', slug:'hunt-showdown', app:594650, rawg:47428,
    early:'2018-02-22', previous:'2018-02-22', full:'2019-08-27',
    publisher:'https://www.huntshowdown.com/news/crytek-launch-hunt-showdown-early-access' },
  { id:'b0bf7d98-315c-4ce7-b9b8-c9dcf5751ddf', slug:'raft', app:648800, rawg:46301,
    early:'2018-05-23', full:'2022-06-20' },
  { id:'577ad50b-d5dd-414e-8745-3181c7a66bbe', slug:'vampire-survivors', app:1794680, rawg:685577,
    early:'2021-12-17', full:'2022-10-20' },
  { id:'2affa3f0-f8b9-4880-8ed7-f325bd8b0c16', slug:'dead-cells', app:588650, rawg:11726,
    early:'2017-05-10', full:'2018-08-07', publisher:'https://deadcells.com/products' },

  { id:'298478cc-4a3e-4892-9ff6-aeeae15dbfd7', slug:'path-of-exile-2', app:2694490, rawg:391403,
    early:'2024-12-06', full:'2026-12-11', previous:'2024-12-06', free:true,
    announcement:'https://store.steampowered.com/news/app/2694490/view/698783137904199598',
    publisher:'https://pathofexile2.com/en/community/post/1425' },
  { id:'267525e0-fe5c-44bf-91c4-c43e4f65ac51', slug:'palworld', app:1623730, rawg:718135,
    early:'2024-01-18', full:'2026-07-09', previous:'2024-01-19', announcedDay:'2026-07-10',
    announcement:'https://store.steampowered.com/news/app/1623730?emgid=695395286786244641' },
  { id:'77f8fd50-f942-4f17-96be-53c15282f4e4', slug:'hades-ii', app:1145350, rawg:891238,
    early:'2024-05-06', full:'2025-09-25' },
  { id:'70c061e2-dc94-4ea9-8313-3a437afcd1ce', slug:'enshrouded', app:1203620, rawg:975605,
    early:'2024-01-24', full:'2026-10-15' },
  { id:'4614d644-480a-4183-b3f4-406b8bcb164f', slug:'slay-the-spire', app:646570, rawg:28121,
    full:'2019-01-23', previous:'2019-01-22' },
  { id:'52e80465-54e8-4c8f-80b8-a4b8bf425225', slug:'slay-the-spire-2', app:2868840, rawg:994601,
    early:'2026-03-05' },
  { id:'19967cd1-8554-4bc9-9299-30cb8e1a6016', slug:'titan-quest-2', app:1154030, rawg:469645,
    early:'2025-08-01', target:'2027-01-19', announcement:'https://titanquest2.thqnordic.com/' },
  { id:'ae07a960-39e8-4053-b38a-7c3a7a5b452b', slug:'no-rest-for-the-wicked', app:1371980, rawg:973539,
    early:'2024-04-18', previous:'2026-10-30', target:'2027-03',
    announcement:'https://norestforthewicked.com/news/no-rest-for-the-wicked-1-0-delay-announcement' },
].map(entry => ({...entry, source:'https://store.steampowered.com/app/'+entry.app+'/',
  observedAt:entry.observedAt ?? ([221100,294100,594650,648800,1794680,588650].includes(entry.app) ? '2026-12-13T20:09:00Z' : '2026-12-13T19:13:00Z'), platform:'Steam', status:entry.full?'released':'early_access',
  precision:entry.full || entry.target?.length===10 ? 'day' : entry.target ? 'month' : 'tba'}));

export function storeReleasePatch(row) {
  const item = storeReleases.find(r => r.app === row.steam_app_id && r.id === row.id && r.slug === row.slug);
  if (!item || (row.rawg_id != null && item.rawg !== row.rawg_id) ||
      ![item.previous,item.full,item.early,item.target].some(day => day && day === row.release_date) ||
      !['','released','full release','early access'].includes(String(row.release_status ?? '').toLowerCase().replace(/[_-]/g,' '))) return {};
  if (!item.full) return !row.release_status ? {release_status:'early_access'} : {};
  return {release_date:item.full, release_status:'released',
    ...(item.free && row.monetization === 'Free' && row.is_free === true && {monetization:'Free',is_free:true})};
}
export function reconcileStoreRelease(row) {
  const patch = storeReleasePatch(row);
  return patch.release_status ? {...row, ...patch} : row;
}
export const movedReleases = storeReleases.filter(r => r.full && r.previous && r.full.slice(0,4)!==r.previous.slice(0,4));
