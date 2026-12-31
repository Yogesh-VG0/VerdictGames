// Reviewed against the exact RAWG record and the publisher/store page.
// This list is for a small number of evidence-backed exceptions. Routine media
// comes from the catalogue and the bounded enrichment worker.
const entries = new Map<number, { title: string; source: string; developer?: string; publisher?: string; landscape?: string; portrait?: string; genres?: string[] }>([
  [1018013, {
    title: 'The Witcher 3: Songs of the Past', source: 'https://store.steampowered.com/app/5006530/',
    landscape: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/5006530/aa82bdf347becaa26859e7fd9576af87a6c1345e/header_alt_assets_0_2x.jpg?t=1793185970',
  }],
  [1021183, {
    title: 'Resident Evil Requiem: Echoes of Spencer', source: 'https://store.steampowered.com/app/5857750/',
    landscape: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/5857750/422372388c5d3e7c0ea21fc5cc05f1d761d65e28/header_2x.jpg?t=1797990201',
  }],
  [1018092, {
    title: 'Alien: Isolation 2', source: 'https://store.steampowered.com/app/4665290/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4665290/13b5924fe541c90cd67039558f2d2674508f8b7c/library_capsule_2x.jpg?t=1782805186',
  }],
  [964145, {
    title: 'Fate/Extra Record', source: 'https://store.steampowered.com/app/2155070/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2155070/c9ca5c7bda94d69be81894643cd2f59887bc3067/library_capsule_2x.jpg?t=1796803525',
  }],
  [1015411, {
    title: 'Tomb Raider: Catalyst', developer: 'Crystal Dynamics', publisher: 'Amazon Game Studios',
    source: 'https://www.playtombraider.com/en-us/catalyst',
    landscape: 'https://images.ctfassets.net/er9ta1axz3q5/5b5JNe4lZqQLXnsiDig80/e1d5ce486497217c26a243672d143058/CATALYST_background_3840x2160.png?fm=webp&q=75&w=1280',
  }],
  [1004517, {
    title: 'The Expanse: Osiris Reborn', developer: 'Owlcat Games', publisher: 'Owlcat Games',
    source: 'https://store.steampowered.com/app/3727390/The_Expanse_Osiris_Reborn/',
    landscape: 'https://cdn.akamai.steamstatic.com/steam/apps/3727390/library_hero.jpg',
  }],
  [962150, {
    title: 'Clockwork Revolution', developer: 'inXile Entertainment', publisher: 'Xbox Game Studios',
    source: 'https://www.xbox.com/en-us/games/clockwork-revolution',
    landscape: 'https://cms-assets.xboxservices.com/assets/fe/31/fe3144d5-614a-421e-9b3d-8266a5744bb8.jpg?n=Clockwork-Revolution_GLP-Page-Hero-1084_1920x1080_01.jpg',
    portrait: 'https://cms-assets.xboxservices.com/assets/66/52/665241f2-ad40-408f-a259-7ba911f61343.jpg?n=Clockwork-Revolution_GLP-Page-Hero-0_1083x1222_01.jpg',
  }],
  [1012187, {
    title: 'They Come in Fives', developer: 'FromZero',
    source: 'https://store.steampowered.com/app/4025380/They_Come_in_Fives/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4025380/35770f7527b14b17f1cd3b1ebc777e02ea76b31f/library_capsule_2x.jpg?t=1777815802',
  }],
  [1021323, {
    title: 'Drillbot Delver', developer: 'Tonik Games',
    source: 'https://store.steampowered.com/app/5116070/',
  }],
  [1021074, {
    title: 'Always With You: Meow & Mystery', developer: 'Snowyowl Studio', publisher: 'Antelus Games',
    source: 'https://store.steampowered.com/app/3437190/Always_With_You_Meow__Mystery/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3437190/0701b7ec37b39f182347509599556a15dc247160/library_capsule_2x.jpg?t=1796028435',
    genres: ['Puzzle'],
  }],
  [1018409, {
    title: 'Guns of Eschaton', developer: 'Eschatology Entertainment', publisher: '4Divinity',
    source: 'https://store.steampowered.com/app/3734220/Guns_of_Eschaton/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3734220/e2af117fbe358809b6c01677796c3e2ddc870912/library_capsule_2x.jpg?t=1796388680',
  }],
  [1020689, {
    title: 'HavenCraft', developer: 'Dionic Software',
    source: 'https://store.steampowered.com/app/2481240/HavenCraft/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2481240/f227ec8c291c0fff46ed939e6eec6838362bbae1/library_capsule_2x.jpg?t=1796416178',
    genres: ['Simulation', 'Strategy'],
  }],
  [1020759, {
    title: 'Elements Destiny', developer: 'ShrooMoon UG', publisher: 'Deck13',
    source: 'https://store.steampowered.com/app/1635500/Elements_Destiny/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1635500/library_600x900_2x.jpg?t=1794491387',
    genres: ['Adventure', 'Indie', 'RPG'],
  }],
  [1015972, {
    title: 'Kena: Scars of Kosmora', developer: 'Ember Lab',
    source: 'https://store.steampowered.com/app/3485810/Kena_Scars_of_Kosmora/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3485810/ee1db48dc1c90d78998db66ef6c7804471842e5a/library_capsule_2x.jpg?t=1776377221',
  }],
  [973389, {
    title: 'Exodus (Archetype Entertainment)', developer: 'Archetype Entertainment', publisher: 'Wizards of the Coast',
    source: 'https://store.steampowered.com/app/3230960/',
    portrait: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3230960/91ea83ac9ff24751c63aec52ed109543bfea4d7e/library_capsule_2x.jpg?t=1795712583',
    genres: ['Action', 'Adventure', 'RPG'],
  }],
]);

export function reviewedUpcomingArtwork(rawgId: number, title: string) {
  // RAWG 984070 links exodusgame.com, the same RPG from Archetype.
  // Retain the provider name on display and share only reviewed artwork.
  if (rawgId === 984070 && title === 'Exodus (2026)') return {...entries.get(973389)!,title};
  const entry = entries.get(rawgId);
  return entry?.title === title ? entry : undefined;
}
