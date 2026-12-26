import {describe,it,expect} from 'vitest';
import {isEnglishText, isGamePageNews, isRelevantGamingHeadline, selectGamingNews} from './news-relevance';
describe('gaming feed relevance',()=>{
 it('recognizes off-topic feed categories without losing digital games and adaptations',()=>{
  for (const [title,path] of [
   ['A fantasy series starts with the death of a character','entertainment/fantasy-shows/article'],
   ['A studio apologizes after a release','studio-anime'],
   ['How to solve today’s Connections','nyt-connections-answers-hints'],
   ['Rare MTG cards are climbing in price','mtg-cards-to-buy'],
   ['The year ahead','magic-the-gathering-most-anticipated'],
   ['Jujutsu Kaisen: Sorcerer Duos Ranked','duos-ranked'],
  ]) expect(isRelevantGamingHeadline(title,'https://example.org/'+path+'/')).toBe(false);
  expect(isRelevantGamingHeadline('Game adaptation gets a trailer','https://example.org/entertainment/story')).toBe(true);
  expect(isRelevantGamingHeadline('MTG Arena gets an update','https://example.org/mtg-arena-news')).toBe(true);
  expect(isRelevantGamingHeadline('Dragon Ball playable characters ranked')).toBe(true);
 });
 it('reads the article language instead of trusting the script or the headline',()=>{
  const outlet=(title:string,contents:string)=>isGamePageNews({title,contents,feedname:'outlet'});
  // An English product name can head an article in any language.
  expect(outlet('Palworld: Side by Side','Крупное обновление Side by Side уже доступно в Steam.')).toBe(false);
  expect(outlet('Palworld Update 1.1','Das neue Update für Palworld ist jetzt da und bringt eine Insel mit den Pals.')).toBe(false);
  expect(outlet('Palworld 1.1','La mise à jour est disponible pour tous les joueurs avec une île et des Pals.')).toBe(false);
  expect(outlet('Palworld 1.1','El juego recibe una isla con más Pals para los jugadores.')).toBe(false);
  // Titles in another script inside an English report stay.
  expect(outlet('東方Project fan game arrives on Steam','The game is out now and it has a demo that you can play.')).toBe(true);
  expect(outlet('Pokémon Légendes arrives','The game was announced with a trailer and it is out in May.')).toBe(true);
  expect(outlet('1.0.30','')).toBe(false);
  expect(isEnglishText('Epic Games удалила Palworld')).toBe(false);
 });
 it('keeps studio posts and drops storefront lists and unrelated entertainment',()=>{
  expect(isGamePageNews({title:'大型アップデート',contents:'',feedname:'steam_community_announcements'})).toBe(true);
  expect(isGamePageNews({title:'Steam Global Top Sellers for week of 8 Sep — 15 September 2026',contents:'The top sellers for the week',feedname:'SteamDB'})).toBe(false);
  expect(isGamePageNews({title:'Uniqlo Reveals New Pokemon T-Shirts For 2027',contents:'The shirts are out now and you can buy them',feedname:'outlet'})).toBe(false);
 });
 it.each([
  "Tech's biggest losers of 2026",
  '8 Best Anime Where Friendship is Built Through Small, Everyday Moments',
  'Harry Potter and the Philosopher’s Stone Review: Episodes 1 & 2',
  'Marvel Showrunner Wants to Give Death Note the Prestige TV Treatment',
  '6 board games like The Traitors for the ultimate cloak-and-dagger deception',
  'Avengers: Doomsday in ScreenX will have things you will not see elsewhere',
  'Dragon Ball Animators Responsible for Leaks Facing Consequences',
  'Blade Runner 2099 release schedule: When is episode 1 on Prime Video?',
  'Wordle hints and answer for November 26',
  'Today’s NYT Connections hints and answers',
  "Star Wars screen tests are starting for Jon Watts' new trilogy",
  'McFarlane Toys Shows Off EA Iron Man 1:10 Scale Statue',
  'Nintendo Fans Can Get a Free Ocarina of Time Holiday Ornament For a Limited Time',
  'Uniqlo Reveals New Pokemon T-Shirts For 2027',
  "Today's Minute Cryptic Answer, Explained - December 5, 2026",
  'Earn A New Sol Ring Promo Card For Spending Money On MTG At Your LGS',
  'Dungeons & Dragons Long Rest Tavern Lets You Run Your Own Inn',
  'New Titanbreach: Kamigawa Leak Reveals The Wanderer Is Returning',
  'Horror-Themed TCG Officially Announces An Expansion Despite Not Being Out Yet',
  "Eiichiro Oda Reveals Scopper Gaban's Supreme Grade Axe In One Piece Volume 116 SBS",
 ])('rejects unrelated entertainment: %s',title=>expect(isRelevantGamingHeadline(title)).toBe(false));
 it.each([
  "Gaming tech’s biggest winners of 2026",
  'The best gaming TVs for PS5 this winter', 'Life is Strange Review: Episode 3 is the game at its best',
  'GTA 6 release day live coverage', 'Nintendo Black Friday Sale Launches Early',
  'Dragon Ball game adds a new playable character',
  'Silent Hill movie adaptation of the video game gets a trailer',
  'An anime crossover comes to this RPG',
  'Sony announces a new PlayStation handheld',
  'Studio employees discuss publishing and developer tools',
  'The story behind Wordle and its original developer',
  'A playable holiday ornament arrives in the in-game store',
  'New T-shirts arrive in the in-game store',
  'Kamigawa arrives in the Magic digital client',
  'Pokémon TCG Pocket reveals its next expansion',
  'A new TCG launches on Steam',
 ])('keeps gaming coverage: %s',title=>expect(isRelevantGamingHeadline(title)).toBe(true));
 it('fills the featured mix with other relevant topics before repeating guides', () => {
   const articles = [
     'Should You Trust Halifax in GTA 6?', 'No Flusher Tags Locations In GTA 6',
     'GTA 6: How To Permanently Increase Your Stamina', 'GTA 6: Red Hulk Quest Guide',
     'Blade Runner 2099 release schedule: When is episode 1 on Prime Video?',
     'Valve reveals a new controller', 'Nintendo Switch Online adds a GameCube classic',
   ].map((title, index) => ({ title, url: 'https://news.example/article/' + index, publisherName: 'Games' }));
   expect(selectGamingNews(articles, 4).map(article => article.title)).toEqual([
     articles[5].title, articles[6].title, articles[0].title, articles[1].title,
   ]);
 });
});
