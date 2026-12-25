/** Narrowly reject off-topic entertainment headlines, including old cached feeds.
 * A feed's gaming category alone is not a relevance guarantee. Keep game
 * adaptations and crossovers when the headline establishes a gaming connection.
 */
export function isRelevantGamingHeadline(title: string, href = ''): boolean {
  const dailyPuzzle = /\b(?:wordle|quordle|strands|nyt connections|mini crossword|daily crossword|daily puzzle|spelling bee|minute cryptic)\b/i;
  const answerGuide = /\b(?:hints?|answers?|solutions?|spoilers?|today'?s|daily)\b/i;
  if (dailyPuzzle.test(title) && answerGuide.test(title)) return false;
  const entertainment = /\b(anime|manga|screenx|screen tests?|live[ -]action|box office|cinema|films?|movies?|tv (?:shows?|series)|television|animators|casting|recast(?:ing)?|cast as|cast to play|actors?|avengers[ :]+doomsday|prime video|netflix series|hbo max)\b/i;
  const gaming = /\b(video[ -]?games?|games?|gaming|gameplay|gamers?|playstation|xbox|nintendo|steam|dlc|esports?|rpg|controller|console)\b/i;
  const schedule = /\b(?:release schedule|when (?:is|does)|where to watch|streaming on)\b.*\b(?:episode|season)\b|\bepisode\s+\d+\b.*\b(?:release date|release schedule|streaming)\b/i;
  const gameConnection = /\b(video[ -]?games?|game adaptation|gameplay|playable|crossover|dlc|game developer|game studio)\b/i;
  const merchandise = /\b(funko(?: pop)?|collectible (?:toy|figure|statue)|scale (?:figure|statue)|action figure|holiday ornament|plush(?:ie| toy)?|merch(?:andise)?|t[ -]?shirts?)\b/i;
  // A franchise or console name alone does not make a shopping story news
  // about a game. Actual in-game items may use the same merchandise terms.
  if (merchandise.test(title) && !/\b(in.game|playable|dlc|in-game store)\b/i.test(title)) return false;
  const physicalCards = /\b(?:tcg|promo card|trading cards?|booster (?:pack|box)|collector booster|local game store|mtg at your lgs|magic: the gathering|kamigawa)\b/i;
  const tabletop = /\b(?:tabletop|board game|dungeons\s*(?:&|and)\s*dragons)\b/i;
  const videoGameContext = /\b(?:video[ -]?game|playable|steam|dlc|game studio|digital client|pok[eé]mon tcg (?:pocket|live)|baldur['’]?s gate)\b/i;
  if ((physicalCards.test(title) || tabletop.test(title)) && !videoGameContext.test(title)) return false;
  if (/\b(?:manga volume|one piece volume\s+\d+|volume\s+\d+\s+sbs)\b/i.test(title) && !gameConnection.test(title)) return false;
  let entertainmentPath = false;
  try { entertainmentPath = /\/(?:tv(?:-shows)?|movies?|film|television)\//i.test(new URL(href).pathname); } catch { /* Title evidence remains usable. */ }
  if (schedule.test(title) || entertainmentPath) return gameConnection.test(title);
  if (!entertainment.test(title)) return true;
  return !/\b(screen tests?|casting|cast as|cast to play|live[ -]action)\b/i.test(title) && gaming.test(title);
}

// Steam mixes regional outlets into every game's feed. The site is English, so
// skip headlines mostly written in another script. Studio posts always stay.
export function isEnglishSiteNews(item: { title: string; feedname?: string }): boolean {
  if (item.feedname === 'steam_community_announcements') return true;
  const letters = item.title.match(/\p{L}/gu) ?? [];
  const latin = item.title.match(/\p{Script=Latin}/gu) ?? [];
  return letters.length > 0 && latin.length * 2 > letters.length;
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
