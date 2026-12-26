/** Narrowly reject off-topic entertainment headlines, including old cached feeds.
 * A feed's gaming category alone is not a relevance guarantee. Keep game
 * adaptations and crossovers when the headline establishes a gaming connection.
 */
export function isRelevantGamingHeadline(title: string, href = ''): boolean {
  const dailyPuzzle = /\b(?:wordle|quordle|strands|nyt connections|mini crossword|daily crossword|daily puzzle|spelling bee|minute cryptic)\b/i;
  const answerGuide = /\b(?:hints?|answers?|solutions?|spoilers?|today'?s|daily)\b/i;
  if (dailyPuzzle.test(title) && answerGuide.test(title)) return false;
  const entertainment = /\b(anime|manga|screenx|screen tests?|live[ -]action|box office|cinema|films?|movies?|tv(?! (?:mode|app|os))|television|showrunners?|season \d+ (?:finale|premiere)|animators|casting|recast(?:ing)?|cast as|cast to play|actors?|avengers[ :]+doomsday|prime video|netflix series|hbo max)\b/i;
  const gaming = /\b(video[ -]?games?|games?|gaming|gameplay|gamers?|playstation|xbox|nintendo|steam|dlc|esports?|rpg|controller|console)\b/i;
  if (/\btech(?:nology)?['’]s (?:biggest |top )?(?:winners|losers)\b/i.test(title) && !gaming.test(title)) return false;
  const schedule = /\b(?:release schedule|when (?:is|does)|where to watch|streaming on)\b.*\b(?:episode|season)\b|\bepisode\s+\d+\b.*\b(?:release date|release schedule|streaming)\b|\breview:\s*(?:season \d+,?\s*)?episodes\s+\d+/i;
  const gameConnection = /\b(video[ -]?games?|game adaptation|gameplay|playable|crossover|dlc|game developer|game studio)\b/i;
  const merchandise = /\b(funko(?: pop)?|collectible (?:toy|figure|statue)|scale (?:figure|statue)|action figure|holiday ornament|plush(?:ie| toy)?|merch(?:andise)?|t[ -]?shirts?)\b/i;
  // A franchise or console name alone does not make a shopping story news
  // about a game. Actual in-game items may use the same merchandise terms.
  if (merchandise.test(title) && !/\b(in.game|playable|dlc|in-game store)\b/i.test(title)) return false;
  const physicalCards = /\b(?:tcg|promo card|trading cards?|booster (?:pack|box)|collector booster|local game store|mtg at your lgs|magic: the gathering|kamigawa)\b/i;
  const tabletop = /\b(?:tabletop|board games?|dungeons\s*(?:&|and)\s*dragons)\b/i;
  const videoGameContext = /\b(?:video[ -]?game|playable|steam|dlc|game studio|digital client|pok[eé]mon tcg (?:pocket|live)|baldur['’]?s gate)\b/i;
  if ((physicalCards.test(title) || tabletop.test(title)) && !videoGameContext.test(title)) return false;
  if (/\b(?:manga volume|one piece volume\s+\d+|volume\s+\d+\s+sbs)\b/i.test(title) && !gameConnection.test(title)) return false;
  let path = '';
  try { path = new URL(href).pathname; } catch { /* Title evidence remains usable. */ }
  if (/\/nyt-connections-(?:answers?|hints?|solutions?)\b/i.test(path)) return false;
  if (/\/(?:magic-the-gathering|mtg)-/i.test(path) &&
      !videoGameContext.test(title) && !/\b(?:arena|online|digital)\b/i.test(title)) return false;
  const entertainmentPath = /\/(?:tv(?:-shows)?|movies?|film|television|entertainment)\/|-anime\/?$/i.test(path);
  if (schedule.test(title) || entertainmentPath) return gameConnection.test(title);
  if (/\b(?:jujutsu kaisen|solo leveling|one piece|dragon ball|naruto)\b.*\branked\b/i.test(title) &&
      !gaming.test(title) && !/\b(?:players?|playable|mods?|builds?|weapons?|tier list)\b/i.test(title)) return false;
  if (!entertainment.test(title)) return true;
  return !/\b(screen tests?|casting|cast as|cast to play|live[ -]action)\b/i.test(title) && gaming.test(title);
}

// Common function words that distinguish these languages from English. Words
// shared with English (die, on, a, in, no) are left out.
const languageWords: Record<string, Set<string>> = {
  en: new Set('the and of to is are was were with for that this from you your has have will can its now after about when how why what out'.split(' ')),
  de: new Set('der das und ist nicht ein eine mit für auf von zu den dem sich auch wird wurde nach bei oder jetzt mehr'.split(' ')),
  fr: new Set('le la les des et est une dans pour sur avec qui que du au aux sont pas plus vous nous cette par'.split(' ')),
  es: new Set('el los las una del que con para por su sus más pero está como ya sobre entre todos juego'.split(' ')),
  pt: new Set('os uma do da dos das que com para por seu sua mais não está como já sobre jogo você'.split(' ')),
  it: new Set('il lo gli una del della dei che con per sono più anche come nel alla questo gioco'.split(' ')),
  pl: new Set('i w z na się nie jest do że to dla przez oraz gry gra już jak po'.split(' ')),
  tr: new Set('ve bir bu için ile olarak çok yeni oyun daha olan gibi kadar'.split(' ')),
};

const plainText = (value: string) => value.replace(/<[^>]*>|https?:\/\/\S+|\[[^\]]*\]|&[a-z#0-9]+;/gi, ' ');

/** Read the language from the article as well as its headline. A game title in
 * either script proves nothing by itself, so unclear items are not accepted. */
export function isEnglishText(title: string, body = ''): boolean {
  const text = plainText(title + ' ' + body);
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (!letters || latin * 5 < letters * 4) return false;
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (language: string) => words.filter(word => languageWords[language].has(word)).length;
  const english = count('en');
  return english > 0 && Object.keys(languageWords).every(language => language === 'en' || count(language) < english);
}

type SteamNewsItem = { title: string; contents?: string; url?: string; feedname?: string };

/** News for one game's page. The studio's own posts always stay. Outlets need
 * an English article that is about games, not a storefront-wide sales list. */
export function isGamePageNews(item: SteamNewsItem): boolean {
  if (item.feedname === 'steam_community_announcements') return true;
  if (/\btop sellers for (?:the )?week\b/i.test(item.title)) return false;
  return isEnglishText(item.title, item.contents) && isRelevantGamingHeadline(item.title, item.url);
}

type Headline = { title: string; url: string; publisherName: string; related?: { name: string }[] };

function guideTopic(article: Headline): string | undefined {
  const title = article.title;
  const prefix = title.match(/^(.{3,50}?)\s*:\s+(?:how|where|what|should|best|all)\b/i)?.[1];
  const guide = /\b(guide|locations?|walkthrough|how to|where to|should you|quests?)\b/i;
  if (!guide.test(title) && !prefix) return undefined;
  const acronym = title.match(/\b[A-Z][A-Z0-9]{1,8}\s+\d{1,2}\b/)?.[0];
  const numberedTitle = title.match(/\b(?:[A-Z][A-Za-z'-]*\s+){1,3}\d{1,2}\b/)?.[0];
  return (acronym || prefix || article.related?.[0]?.name || numberedTitle)?.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function headlinePriority(article: Headline): number {
  const title = article.title;
  if (/\b(how (?:to|long|much)|where to|what time|which (?:class|weapon)|walkthrough|tips and tricks|explained|guide|locations?|quests?|tier list|ranked|should you)\b/i.test(title)) return 2;
  if (/\b(announc\w*|reveals?|confirms?|release date|launch\w*|delay\w*|updat\w*|expansion|patch|trailer|review|layoffs?|studio closure|acqui(?:res?|sition)|game awards|developers?)\b/i.test(title)) return 0;
  return 1;
}

export function selectGamingNews<T extends Headline>(articles: T[], limit = articles.length): T[] {
  const seenTitles = new Set<string>();
  const seenUrls = new Set<string>();
  const guideCounts = new Map<string, number>();
  const preferred: T[] = [];
  const repeated: T[] = [];
  for (const article of articles) {
    if (!article.publisherName?.trim() || !isRelevantGamingHeadline(article.title, article.url)) continue;
    let url: URL;
    try { url = new URL(article.url); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname === '/') continue;
    const title = article.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    const link = url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '');
    if (!title || seenTitles.has(title) || seenUrls.has(link)) continue;
    seenTitles.add(title);
    seenUrls.add(link);
    const topic = guideTopic(article);
    const count = topic ? guideCounts.get(topic) ?? 0 : 0;
    if (topic) guideCounts.set(topic, count + 1);
    (count >= 2 ? repeated : preferred).push(article);
  }
  return [...preferred.sort((a, b) => headlinePriority(a) - headlinePriority(b)), ...repeated].slice(0, limit);
}
