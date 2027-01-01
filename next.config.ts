import type { NextConfig } from "next";

const localConnectSrc = process.env.NODE_ENV === "development"
  ? " http://127.0.0.1:54321 ws://127.0.0.1:54321 http://localhost:54321 ws://localhost:54321"
  : "";

const productionConnectSrc = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? ` ${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin} wss://${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host}`
  : "";
const evalSource = process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : "";

const nextConfig: NextConfig = {
  async redirects() {
    return [
      {source:'/deals',destination:'/search?tab=deals',permanent:true},
      {source:'/free-to-play',destination:'/search?tab=free',permanent:true},
      {
      source: "/developers/iron-gate-studio",
      destination: "/developers/dvoid",
      permanent: true,
    }];
  },
  async headers() {
    return [
      ...['/library/lists/:path*', '/api/admin/:path*'].map(source => ({
        source,
        headers:[
          {key:'Cache-Control',value:'private, no-store, max-age=0'},
          {key:'CDN-Cache-Control',value:'private, no-store'},
          {key:'Vercel-CDN-Cache-Control',value:'private, no-store'},
          {key:'Vary',value:'Cookie'},
        ],
      })),
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Same-origin analytics requests must not carry search or account URLs.
          { key: "Referrer-Policy", value: "strict-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "Content-Security-Policy", value: `default-src 'self'; script-src 'self' 'unsafe-inline'${evalSource} https://va.vercel-scripts.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'${productionConnectSrc}${localConnectSrc} https://vitals.vercel-insights.com https://va.vercel-scripts.com; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'none'; media-src 'self' https:; object-src 'none'; base-uri 'self'; form-action 'self';` },
        ],
      },
      ...['/auth/confirm', '/reset-password'].map(source => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
          { key: 'CDN-Cache-Control', value: 'private, no-store' },
          { key: 'Vercel-CDN-Cache-Control', value: 'private, no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      })),
    ];
  },
  images: {
    qualities: [75, 85],
    remotePatterns: [
      { protocol: 'https', hostname: 'proxy.gxcorner.games', port: '', pathname: '/resizer/assets/**' },
        { protocol: 'https', hostname: 'www.playbalatro.com', port: '', pathname: '/press-kit/KeyArt/Balatro_keyart.png', search: '' },
      ...['images.igdb.com', 'media.rawg.io', 'res.cloudinary.com', 'cdn.akamai.steamstatic.com',
        'shared.akamai.steamstatic.com', 'shared.fastly.steamstatic.com', 'cdn.cloudflare.steamstatic.com',
        'steamcdn-a.akamaihd.net', 'avatars.akamai.steamstatic.com', 'avatars.githubusercontent.com',
        'lh3.googleusercontent.com', 'play-lh.googleusercontent.com', 'is1-ssl.mzstatic.com',
        'is2-ssl.mzstatic.com', 'is3-ssl.mzstatic.com', 'is4-ssl.mzstatic.com', 'is5-ssl.mzstatic.com',
      ].map(hostname => ({ protocol: 'https' as const, hostname, port: '' })),
      ...(process.env.NEXT_PUBLIC_SUPABASE_URL ? [{ protocol: 'https' as const,
        hostname: new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname, port: '', pathname: '/storage/v1/object/public/**' }] : []),
    ],
    maximumRedirects: 0,
  },
};

export default nextConfig;
