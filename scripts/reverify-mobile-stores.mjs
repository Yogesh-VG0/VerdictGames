import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { getGooglePlayApp } from '../src/lib/external/googleplay.ts';
import { lookupAppStoreById } from '../src/lib/external/appstore.ts';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { startRun, finishRun } from './lib/scheduler-logger.mjs';

const identity = value => typeof value === 'string'
  ? value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '';

function equivalent(left, right) {
  return Boolean(identity(left) && identity(left) === identity(right));
}

/** Exact provider ID, storefront URL and existing audited title/developer. */
export function verifiesMobileStore(candidate, current) {
  if (!current || !equivalent(candidate.title, current.title) ||
      !equivalent(candidate.developer, current.developer)) return false;
  try {
    const link = new URL(current.url);
    if (link.protocol !== 'https:' || link.username || link.password || link.port) return false;
    if (candidate.store === 'google_play') return link.hostname === 'play.google.com' &&
      link.pathname === '/store/apps/details' && link.searchParams.get('id') === candidate.external_id &&
      current.id === candidate.external_id && /^GAME(?:_|$)/.test(current.genreId ?? '');
    return candidate.store === 'app_store' && link.hostname === 'apps.apple.com' &&
      link.pathname.split('/').at(-1) === 'id' + candidate.external_id &&
      String(current.id) === candidate.external_id && current.genreId === '6014';
  } catch {
    return false;
  }
}

async function observe(candidate, providers) {
  if (candidate.store === 'google_play' && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(candidate.external_id)) {
    const p = await providers.google(candidate.external_id);
    return p && { id: p.appId, url: p.url, title: p.title, developer: p.developer, genreId: p.genreId };
  }
  if (candidate.store === 'app_store' && /^\d{1,15}$/.test(candidate.external_id)) {
    const p = await providers.apple(Number(candidate.external_id));
    return p && { id: p.trackId, url: p.trackViewUrl, title: p.trackName, developer: p.artistName, genreId: String(p.primaryGenreId) };
  }
  return null;
}

export async function verifyKnownMobileStores(sql, pivot, providers = { google: getGooglePlayApp, apple: lookupAppStoreById }) {
  const candidates = await sql.begin('read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    await tx`SET LOCAL ROLE anon`;
    return tx`
      WITH page AS MATERIALIZED (
        SELECT id,game_id,store,external_id,title,developer,is_verified FROM public.mobile_store_listings
        WHERE id>=${pivot}::uuid ORDER BY id LIMIT 32
      )
      SELECT DISTINCT ON (m.store) m.* FROM page m JOIN public.games g ON g.id=m.game_id
      WHERE m.is_verified AND m.title<>'' AND m.developer IS NOT NULL ORDER BY m.store,m.id
    `;
  });
  const checks = await Promise.all(candidates.map(async candidate => {
    const current = await observe(candidate, providers).catch(() => null);
    return { store: candidate.store, game: candidate.game_id,
      outcome: verifiesMobileStore(candidate, current) ? 'verified' : 'deferred' };
  }));
  return checks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seed = createHash('sha256').update(process.env.AUTOMATIC_SLOT ?? new Date().toISOString()).digest('hex');
  const pivot = seed.slice(0, 32).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  const sql = connectDb('mobile-store-reverify');
  let run;
  try {
    run = await startRun(sql, 'mobile-store-reverify', {}, { strict: true });
    const checks = await verifyKnownMobileStores(sql, pivot);
    const verified = checks.filter(check => check.outcome === 'verified').length;
    await finishRun(sql, run.id, { strict: true, rows_scanned: checks.length, rows_updated: 0,
      outcome: verified ? 'success' : 'deferred', metadata: { verified, checks } });
    console.log(JSON.stringify({ operation: 'mobile-store-reverify', checked: checks.length, verified }));
  } catch (error) {
    if (run?.id) await finishRun(sql, run.id, { error_message: error.message, strict: true });
    throw error;
  } finally {
    await closeDb(sql, 'mobile-store-reverify');
  }
}
