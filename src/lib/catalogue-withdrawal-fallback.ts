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
