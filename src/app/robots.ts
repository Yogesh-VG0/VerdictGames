import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", disallow: "/" },
      {
        userAgent: [
          "Googlebot", "Googlebot-Image", "Googlebot-Video", "Googlebot-News",
          "SemrushBot", "SiteAuditBot", "SemrushBot-BA", "SemrushBot-SI",
          "SemrushBot-SWA", "SemrushBot-OCOB", "SemrushBot-FT", "SemrushBot-ESI",
        ],
        allow: "/",
        disallow: ["/api/", "/admin/"],
      },
      // This preference controls Google's AI use independently of Search indexing.
      { userAgent: "Google-Extended", disallow: "/" },
    ],
    sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/sitemap-community.xml`],
  };
}
