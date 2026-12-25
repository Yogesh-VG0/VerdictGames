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
  // Exact Steam apps that left Early Access. RAWG kept the first playable day
  // or no lifecycle status. The earlier day is not presented as verified.
  { id:'f81cc77c-b33d-419d-892d-aa450d6c0333', slug:'battlerite', app:504370, rawg:10031, full:'2017-11-08', previous:'2016-09-20', observedAt:'2026-12-25T20:05:00Z' },
  { id:'6bd682d9-170e-4657-9888-7868e455de34', slug:'brotato', app:1942280, rawg:857690, full:'2023-06-23', previous:'2022-09-27', observedAt:'2026-12-25T20:05:00Z' },
  { id:'f8a3d606-ae89-4d4c-81c1-a0a986713edb', slug:'carx-drift-racing-online', app:635260, rawg:44215, full:'2017-11-17', previous:'2017-07-07', observedAt:'2026-12-25T20:05:00Z' },
  { id:'7303cc6a-2096-4a39-a6d9-692472ceb9c3', slug:'clone-drone-in-the-danger-zone', app:597170, rawg:9959, full:'2021-07-27', previous:'2016-09-26', observedAt:'2026-12-25T20:05:00Z' },
  { id:'9d689387-60af-4fdb-a230-6838da9474f5', slug:'deep-rock-galactic-survivor', app:2321470, rawg:973786, full:'2025-09-17', previous:'2024-02-14', observedAt:'2026-12-25T20:05:00Z' },
  { id:'df3b3ea1-3d90-470f-8d40-9b6a231cffbf', slug:'golf-with-your-friends', app:431240, rawg:10436, full:'2020-05-19', previous:'2016-01-29', observedAt:'2026-12-25T20:05:00Z' },
  { id:'7f897f40-f479-47f0-9d56-a7da492cb632', slug:'green-hell', app:815370, rawg:61152, full:'2019-09-05', previous:'2018-08-29', observedAt:'2026-12-25T20:05:00Z' },
  { id:'c0c11934-d1e1-4db3-b1ee-72b8d7d07e6b', slug:'gunfire-reborn', app:1217060, rawg:449160, full:'2021-11-17', previous:'2020-05-22', observedAt:'2026-12-25T20:05:00Z' },
  { id:'8773d44f-9d58-4305-b49a-f8554b5d8dec', slug:'oxygen-not-included', app:457140, rawg:9880, full:'2019-07-30', previous:'2017-05-18', observedAt:'2026-12-25T20:05:00Z' },
  { id:'0cb2f186-caa0-492c-ae2d-1cd17980f92d', slug:'pavlov-vr', app:555160, rawg:10204, full:'2024-12-04', previous:'2017-02-27', observedAt:'2026-12-25T20:05:00Z' },
  { id:'f58da21b-0501-4d3e-b426-b1db45354a51', slug:'space-engineers', app:244850, rawg:10028, full:'2019-02-28', previous:'2013-10-23', observedAt:'2026-12-25T20:05:00Z' },
  { id:'d3ab2965-f637-4823-ad8a-5efd1e6e93ec', slug:'stranded-deep', app:313120, rawg:10868, full:'2022-08-10', previous:'2015-01-23', observedAt:'2026-12-25T20:05:00Z' },
  { id:'d9816754-9aac-420c-b39b-d9a28205c3b6', slug:'the-planet-crafter', app:1284190, rawg:758571, full:'2024-04-10', previous:'2022-03-23', observedAt:'2026-12-25T20:05:00Z' },
  { id:'818894d7-d141-4eb4-a0aa-02f261b92442', slug:'vampire-the-masquerade-bloodhunt', app:760160, rawg:662357, full:'2022-04-27', previous:'2021-09-07', observedAt:'2026-12-25T20:05:00Z' },
  { id:'10ee93a8-cdef-42af-861d-eb832747a9c1', slug:'against-the-storm', app:1336490, rawg:494484, full:'2023-12-08', observedAt:'2026-12-25T20:05:00Z' },
  { id:'b79932dd-c091-48b8-8dd7-f35d817fed94', slug:'beat-saber', app:620980, rawg:58325, full:'2019-05-21', observedAt:'2026-12-25T20:05:00Z' },
  { id:'3fe5857e-e446-43bc-8f87-a661d6ccd839', slug:'blade-and-sorcery', app:629730, rawg:258363, full:'2024-06-17', observedAt:'2026-12-25T20:05:00Z' },
  { id:'371f5f50-cc6a-4671-979c-0a50e7c132fd', slug:'dave-the-diver', app:1868140, rawg:871264, full:'2023-06-28', observedAt:'2026-12-25T20:05:00Z' },
  { id:'d3454688-d9b9-489b-b8be-1894f155fbe2', slug:'ender-lilies-quietus-of-the-knights', app:1369630, rawg:537743, full:'2021-06-22', observedAt:'2026-12-25T20:05:00Z' },
  { id:'e667ce6c-cb3c-44d3-b744-0ca9d6bff216', slug:'kenshi', app:233860, rawg:11587, full:'2018-12-06', observedAt:'2026-12-25T20:05:00Z' },
  { id:'5de72f8e-bdbd-466f-af7c-4b67b71d0f4f', slug:'last-epoch', app:899770, rawg:301516, full:'2024-02-21', observedAt:'2026-12-25T20:05:00Z' },
  { id:'a4522189-5cac-4903-90c3-f51b3152b78e', slug:'northgard', app:466560, rawg:11214, full:'2018-03-06', observedAt:'2026-12-25T20:05:00Z' },
  { id:'b548d39b-30dc-4a50-b745-e90f1a3212d9', slug:'sanabi', app:1562700, rawg:710407, full:'2023-11-09', observedAt:'2026-12-25T20:05:00Z' },
  { id:'dcc3da60-45e4-4f99-9e13-2ecb03e933e2', slug:'skul-the-hero-slayer', app:1147560, rawg:412477, full:'2021-01-21', observedAt:'2026-12-25T20:05:00Z' },
  { id:'de6c400a-8f20-4f7f-bf09-5f4ea192698a', slug:'slime-rancher-2', app:1657630, rawg:618709, full:'2025-09-23', observedAt:'2026-12-25T20:05:00Z' },
  { id:'83b0965a-28fc-4fb3-8492-f0dcc5ba31b6', slug:'subnautica-below-zero', app:848450, rawg:287342, full:'2021-05-14', observedAt:'2026-12-25T20:05:00Z' },
  { id:'09ecad5d-51dd-41e8-9459-1e5025ef874f', slug:'v-rising', app:1604030, rawg:602224, full:'2024-05-08', observedAt:'2026-12-25T20:05:00Z' },
  { id:'b99113f4-d769-42f7-97a1-f2266a8a0f6b', slug:'wolcen-lords-of-mayhem', app:424370, rawg:11484, full:'2020-02-13', observedAt:'2026-12-25T20:05:00Z' },
  { id:'cbb91ccb-73bb-42d2-853b-c65ce80fd149', slug:'wreckfest', app:228380, rawg:42060, full:'2018-06-13', observedAt:'2026-12-25T20:05:00Z' },
  // The row that owns this app has no release day.
  { id:'7277cd30-8793-4b76-8378-c3d85de83710', slug:'warhammer-40000-space-marine-2', app:2183900, rawg:988673, full:'2024-09-09', undated:true, observedAt:'2026-12-25T20:05:00Z' },
].map(entry => ({...entry, source:'https://store.steampowered.com/app/'+entry.app+'/',
  observedAt:entry.observedAt ?? ([221100,294100,594650,648800,1794680,588650].includes(entry.app) ? '2026-12-13T20:09:00Z' : '2026-12-13T19:13:00Z'), platform:'Steam', status:entry.full?'released':'early_access',
  precision:entry.full || entry.target?.length===10 ? 'day' : entry.target ? 'month' : 'tba'}));

export function storeReleasePatch(row) {
  const item = storeReleases.find(r => r.app === row.steam_app_id && r.id === row.id && r.slug === row.slug);
  if (!item || (row.rawg_id != null && item.rawg !== row.rawg_id) ||
      !(item.undated && row.release_date === null) &&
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
