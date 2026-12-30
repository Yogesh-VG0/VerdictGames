export function GET() {
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Developer directory temporarily unavailable | Verdict Games</title>
<style>main{margin:10vh auto;padding:1rem;max-width:36rem;font:1.1rem/1.5 system-ui,sans-serif}a{display:inline-block;padding:.75rem 1rem .75rem 0}</style>
</head><body><main>
<h1>Developer directory temporarily unavailable</h1>
<p>We could not verify the latest studio list. Please try again in a minute.</p>
<a href="/developers">Try again</a> <a href="/explore">Explore games</a>
</main></body></html>`, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "60",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
