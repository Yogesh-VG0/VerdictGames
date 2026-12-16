export const libraryColumns = 'game_id,user_id,status,personal_rating,hours_played,game:games!inner(genres)';
export const libraryBatch = 250;
const statuses = new Set(['wishlist','playing','completed','paused','dropped']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// Exact remaining counts detect truncated pages and membership drift. The edge
// delegates large libraries to the application instead of looping over REST.
export async function collectLibraryStats(owner, readPage, singlePage = false) {
  const stats = { total:0, wishlist:0, playing:0, completed:0, paused:0, dropped:0,
    totalHours:0, averageRating:0, genreBreakdown:Object.create(null) };
  let expected, after, ratings=0, sum=0, tenths=0;
  do {
    const {rows,count} = await readPage(after,libraryBatch);
    if (!Number.isSafeInteger(count) || count<0 || !Array.isArray(rows) ||
        rows.length>Math.min(libraryBatch,count) || (!rows.length && count))
      throw Error('Incomplete library response');
    expected ??= count;
    if (expected !== stats.total+count) throw Error('Library changed during read');
    if (singlePage && rows.length<count) return null;
    for (const row of rows) {
      if (row.user_id!==owner || !uuid.test(row.game_id) || (after && row.game_id<=after) ||
          !statuses.has(row.status)) throw Error('Unexpected library entry');
      after=row.game_id;
      stats.total++;
      stats[row.status]++;
      const hours=Number(row.hours_played ?? 0);
      if (!Number.isFinite(hours)) throw Error('Invalid play time');
      tenths+=Math.round(hours*10);
      if (row.personal_rating!=null) {
        if (!Number.isInteger(row.personal_rating) || row.personal_rating<0 || row.personal_rating>100)
          throw Error('Invalid personal rating');
        sum+=row.personal_rating;
        ratings++;
      }
      const genres=row.game?.genres ?? [];
      if (!Array.isArray(genres)) throw Error('Invalid genres');
      for (const genre of genres) {
        if (typeof genre!=='string') throw Error('Invalid genre');
        stats.genreBreakdown[genre]=(stats.genreBreakdown[genre] ?? 0)+1;
      }
    }
  } while (stats.total<expected);
  stats.totalHours=tenths/10;
  stats.averageRating=ratings ? Math.round(sum/ratings) : 0;
  return stats;
}
