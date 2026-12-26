import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/admin/"],
      },
      {
        userAgent: "Googlebot",
        allow: "/",
        disallow: ["/api/", "/admin/"],
      },
      // More specific agents do not inherit the wildcard group. Retain
      // baseline exclusions and public discovery, including two-game links.
      {
        userAgent: ["PerplexityBot", "ExaSearchBot"],
        allow: ["/", "/compare?g1=*&g2="],
        disallow: ["/api/", "/admin/", "/compare?g1=", "/search?q=", "/search?*&q="],
      },
    ],
    // Signed catalogue snapshots cannot include mutable lists and profiles.
    // Their public-only route checks visibility on each request.
    sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/sitemap-community.xml`],
  };
}

