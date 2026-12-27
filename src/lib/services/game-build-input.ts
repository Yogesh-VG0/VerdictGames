import { readFileSync } from 'node:fs';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { openDocuments } from '../../../scripts/lib/document-pack.mjs';
import { visibilityExclusions } from '../catalogue-admission';
import { withdrawnCatalogueFallback } from '../catalogue-withdrawal-fallback';
import { GAME_BUILD_COLUMNS, needsLivePurchaserPath } from './document-contract';
import { isPublicContentAllowed } from '../utils/public-safety.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '../utils/game-slug-redirects.mjs';
import type { GameRow } from '../supabase/types';

// Use only in isolated production builds. The digest is supplied independently
// of both files. No inputs are required or consumed by request-time servers.
function buildInput() {
  if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) return null;
  const fingerprint = process.env.VERDICT_BUILD_GAME_FINGERPRINT;
  if (fingerprint === undefined) return null;
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('Invalid game build fingerprint');
  const manifest = readFileSync('.verdict-build/games.json');
  return openDocuments('.verdict-build/games.bin', manifest, {revision: visibilityExclusions, fingerprint});
}

let pending: ReturnType<typeof buildInput> | undefined;
function input() {
  if (pending === undefined) pending = buildInput();
  return pending;
}

export async function gameBuildParams() {
  const source = await input();
  return source ? source.slugs.map((slug: string) => ({slug})) : [];
}

export async function gameBuildRecord(slug: string): Promise<{ record: GameRow; hasPlayerSample: boolean } | undefined> {
  const source = input();
  if (!source) return undefined;
  const row = await (await source).read(slug);
  if (row.slug !== slug || !row.title?.trim() || row.is_adult !== false ||
      Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, slug) || withdrawnCatalogueFallback('/game/' + slug) ||
      needsLivePurchaserPath(row) || !isPublicContentAllowed(row) ||
      typeof row.has_player_sample !== 'boolean' ||
      (row.has_player_sample && !(Number.isSafeInteger(row.steam_app_id) && row.steam_app_id > 0)) ||
      Object.keys(row).length !== GAME_BUILD_COLUMNS.length ||
      !GAME_BUILD_COLUMNS.every(column => Object.hasOwn(row, column))) {
    throw Error('Unqualified game build record');
  }
  const { has_player_sample: hasPlayerSample, ...fields } = row;
  return { hasPlayerSample, record: { ...fields, current_players: null, players_updated_at: null,
    peak_players_24h: null, momentum: null } };
}
