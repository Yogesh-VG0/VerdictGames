import { deniedCatalogueResponse } from '@/lib/catalogue-identity.mjs';

// A Server Component notFound() can return 200 over Flight. The release
// routes only the exact settled paths here, before the renderer starts.
export function GET() {
  return deniedCatalogueResponse();
}

export const HEAD = GET;
