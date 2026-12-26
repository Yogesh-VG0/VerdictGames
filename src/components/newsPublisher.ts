// Feeds name themselves inconsistently ("Ign: news", "Latest Articles Feed").
// Name the outlet from the article's own domain when we know it.
const outlets: Record<string, string> = {
  'pcgamer.com': 'PC Gamer', 'gamerant.com': 'Game Rant', 'thegamer.com': 'TheGamer',
  'polygon.com': 'Polygon', 'fextralife.com': 'Fextralife',
  'dualshockers.com': 'DualShockers', 'engadget.com': 'Engadget', 'gamesradar.com': 'GamesRadar+', 'ign.com': 'IGN',
};

export function newsPublisher(name: string, href: string): string {
  let host: string;
  try { host = new URL(href).hostname; } catch { return name; }
  // Regional editions use subdomains, for example adria.ign.com.
  return outlets[Object.keys(outlets).find(domain => host === domain || host.endsWith('.' + domain)) ?? ''] ?? name;
}
