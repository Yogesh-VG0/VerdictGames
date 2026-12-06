import { readFileSync } from 'node:fs';
import { mapGameRow } from '@/lib/db/mappers';
import type { GameRow } from '@/lib/supabase/types';
import type { DeveloperHub } from '@/lib/api';
import type { GameDetailLookupResult } from '@/lib/services/game-detail';
import { slugify } from '@/lib/utils/slugify';
import { reviewedGameMetadata } from '@/lib/utils/reviewed-game-metadata.mjs';

type ExportInput = { games: GameRow[]; gameSlugs: string[]; developerSlugs: string[] };
let input: ExportInput | undefined;
let gamesBySlug: Map<string, GameRow> | undefined;

export function catalogueRenderInput(): ExportInput {
  const path = process.env.CATALOGUE_RENDER_INPUT;
  if (!path) throw new Error('Catalogue export input is missing');
  return input ??= JSON.parse(readFileSync(path, 'utf8')) as ExportInput;
}

export async function loadExportGame({ slug }: Parameters<typeof import('@/lib/services/game-detail').loadGameDetail>[0]): Promise<GameDetailLookupResult> {
  gamesBySlug ??= new Map(catalogueRenderInput().games.map(game => [game.slug, game]));
  const row = gamesBySlug.get(slug);
  const requested = { requestedSlug: slug, blockedRequestedSlug: false, redirectSlug: null };
  if (!row) return { ...requested, status: 'not-found' };
  const game = mapGameRow(row);
  // An immutable document may outlive an observation by weeks. Read Steam
  // activity from the existing public detail endpoint after hydration.
  delete game.currentPlayers;
  delete game.playersUpdatedAt;
  return { ...requested, status: 'ok', game, canonicalSlug: slug, shouldRedirect: false, resolvedVia: 'slug', refreshableFields: true };
}

export async function loadExportDeveloper(slug: string): Promise<DeveloperHub | null> {
  const rows = catalogueRenderInput().games.filter(row => row.cover_image && slugify(row.developer) === slug);
  if (!rows.length) return null;
  const name = rows.length === 1 ? reviewedGameMetadata(rows[0]).developer ?? rows[0].developer
    : rows.map(row => row.developer).sort()[0];
  const games = rows.map(mapGameRow).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.id.localeCompare(b.id));
  const averageScore = Math.round(games.reduce((sum, game) => sum + game.score, 0) / games.length);
  return { name, slug, games, gameCount: games.length, averageScore };
}
