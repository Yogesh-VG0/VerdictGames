import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  const privatePaths = ["/api/", "/admin/", "/auth/", "/settings", "/library"];
  // Keep canonical Explore collections and sort-only Browse pages discoverable.
  const facets = [
    "/search?*q=", "/search?*page=", "/search?*platform=", "/search?*publisher=",
    "/search?*developer=", "/search?*genre=", "/explore?*page=", "/explore?*pageSize=",
    "/explore?*platform=", "/calendar?*month=", "/compare?",
  ];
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
        disallow: [...privatePaths, ...facets],
      },
      {
        userAgent: [
          "Google-InspectionTool", "Discordbot", "WhatsApp", "TelegramBot", "redditbot",
          "Slackbot", "Slackbot-LinkExpanding", "LinkedInBot", "Twitterbot", "facebookexternalhit", "Facebot",
        ],
        allow: "/",
        disallow: privatePaths,
      },
      // These preference tokens control downstream use independently of indexing.
      { userAgent: "Google-Extended", disallow: "/" },
      { userAgent: "Applebot-Extended", disallow: "/" },
    ],
    sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/sitemap-community.xml`],
  };
}
