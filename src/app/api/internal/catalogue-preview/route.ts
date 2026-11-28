import { createVercelCataloguePreview } from "@/lib/services/hybrid-vercel-preview";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return createVercelCataloguePreview(process.env)(request);
}
