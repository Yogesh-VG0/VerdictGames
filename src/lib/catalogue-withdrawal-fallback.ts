import { createHash } from 'node:crypto';
import { catalogueIdentityPath, deniedCatalogueResponse, isWithdrawn, withdrawalDigests } from './catalogue-identity.mjs';
export { catalogueIdentityPath };

// A previous sitemap window may survive deployment. Reuse it only under
// the identical settled withdrawal set, including developer paths.
export const withdrawalRevision = createHash('sha256').update(withdrawalDigests).digest('hex');

export function withdrawnCatalogueFallback(pathname: string) {
  const path = catalogueIdentityPath(pathname);
  if (path === null) return null;
  if (path !== false && !isWithdrawn(createHash('sha256').update(path).digest('hex'))) return null;
  return deniedCatalogueResponse();
}

// Check the embedded game before serializing a public feed, including rows
// returned by an older PostgREST snapshot. Never expose a missing relationship.
export function visibleCatalogueGame(game: unknown): boolean {
  if (!game || typeof game !== 'object' || !('slug' in game)) return false;
  const slug = game.slug;
  return typeof slug === 'string' && slug.trim() === slug && !!slug && !slug.includes('/')
    && slug !== '.' && slug !== '..' && !withdrawnCatalogueFallback('/game/' + slug);
}
