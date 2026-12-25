import {describe,it,expect} from 'vitest';
import {isEnglishSiteNews, isRelevantGamingHeadline, selectGamingNews} from './news-relevance';
describe('gaming feed relevance',()=>{
 it('keeps studio posts and Latin headlines, and skips regional outlets in another script',()=>{
  expect(isEnglishSiteNews({title:'Epic Games удалила Palworld из своего магазина',feedname:'PlayGround.ru'})).toBe(false);
  expect(isEnglishSiteNews({title:'パルワールドの最新情報',feedname:'outlet'})).toBe(false);
  expect(isEnglishSiteNews({title:'v1.1.1: Bug fixes',feedname:'PC Gamer'})).toBe(true);
  expect(isEnglishSiteNews({title:'Pokémon Légendes arrives',feedname:'PC Gamer'})).toBe(true);
  expect(isEnglishSiteNews({title:'1.0.30',feedname:'outlet'})).toBe(false);
  expect(isEnglishSiteNews({title:'大型アップデート',feedname:'steam_community_announcements'})).toBe(true);
 });
 it.each([
  '8 Best Anime Where Friendship is Built Through Small, Everyday Moments',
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
