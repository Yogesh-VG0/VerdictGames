import { isPublicContentAllowed } from '../utils/public-safety.mjs';

export const calendarFeedKey = 'discovery:igdb:calendar:v1';
export const calendarCapacity = 160;
const day = 86_400_000;
const platforms = new Set(['PC (Microsoft Windows)', 'PlayStation 5', 'PlayStation 4', 'Xbox One',
  'Xbox Series X|S', 'Nintendo Switch', 'Nintendo Switch 2', 'Android', 'iOS', 'Mac', 'Linux']);
const id = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const media = value => typeof value === 'string' && /^[a-z0-9_]{1,64}$/i.test(value);

export function validCalendarRow(row) {
  return row && id(row.igdb) && (row.steam === null || id(row.steam)) &&
    typeof row.slug === 'string' && /^[a-z0-9-]{1,100}$/.test(row.slug) &&
    typeof row.title === 'string' && row.title.trim().length > 0 && row.title.length <= 140 &&
    !/\b(demo|playtest|beta|trial|prologue|soundtrack|dlc|season pass|bundle|alpha)\b/i.test(row.title) &&
    isPublicContentAllowed({title: row.title, slug: row.slug}) &&
    media(row.cover) && (row.shot === null || media(row.shot)) &&
    Array.isArray(row.platforms) && row.platforms.length > 0 && row.platforms.length <= platforms.size &&
    row.platforms.every(name => platforms.has(name)) && ['early','full'].includes(row.kind) &&
    typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && Number.isFinite(Date.parse(row.date)) &&
    new Date(row.date).toISOString().startsWith(row.date) && Number.isSafeInteger(row.seen);
}

// Page time is not observation time. Retaining an older event in a later
// successful snapshot must never renew the evidence behind that event.
export function activeCalendarRows(snapshot, now) {
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.events) || snapshot.events.length > calendarCapacity ||
      !snapshot.events.every(validCalendarRow)) throw Error('Invalid IGDB calendar snapshot');
  return snapshot.events.filter(row => row.seen <= now && row.seen >= now - 7 * day &&
    Date.parse(row.date) >= now - 31 * day && Date.parse(row.date) <= now + 90 * day);
}
