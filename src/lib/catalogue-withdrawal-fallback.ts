import { createHash } from 'node:crypto';

// Exact game and developer paths for the settled incumbent withdrawal.
const withdrawnPaths = new Set([
  'adf949b01b1b79c3a59909ac99fd432a365427e011962af1633ee5842f2ae773',
  '04bad07bc3883fa984283c93ed6009d5ff69416d14d2173cc72e7f4b1a9060fa',
  '05adaa755012c434dc98558a1abd3b5f7be92e65699679c2c5501224fa9152dd',
  '06ed0cbd75d3c97c4984073fbd4794bcbf95d74abc824e38c874fed36344d339',
  '1859c4f5e7b3201c9e672f20f8eb235a21ea3e4a7b5110609297f12f215c18cb',
  '3d4db505b00f11997137aa0edf767f84b82c0b590fa7ddea53419309c4b530df',
  '7afd2ac5fa8f3e7903a5adb9b32b5723caccb0fbaebf2cae631599e8cc90cf9b',
  '863f297a3e12ae83ba8f288ac256aabe2850a21582191e6ea089a0731b17734f',
  '8938e54d1464601a5186cf420c6001fb1a20efcf33bbe2215ab0688be54c0e33',
  'b14290d72a055caf2c461344b29e532ee5cf82bd20730d3fd616c5191202058d',
  'b1aaec0d40500631a87a3b6ec0aecf4eaa72ac8e91a1133789c18a7b1fd2baa5',
  'ca6e53d1b7ff902bebbfb94e1aeac3da4e9eab248ec5606633ab4d07e7f6c182',
  'fbf1524bd1ecbfc5ba01ead13efbfa9e7a45aa9e0124cfdfeb32c41ba01ac12d',
]);

// A previous sitemap window may survive deployment. Reuse it only under
// the identical settled withdrawal set, including developer paths.
export const withdrawalRevision = createHash('sha256').update([...withdrawnPaths].sort().join(',')).digest('hex');

// API detail and panel routes share the page's settled identity. Never
// match private account, library or administrative endpoints here.
export function catalogueIdentityPath(pathname: string) {
  let path = pathname.toLowerCase();
  if (path.startsWith('/api/games/')) path = '/game/' + path.slice('/api/games/'.length);
  if (path.startsWith('/api/developers/')) path = path.slice('/api'.length);
  if (!path.startsWith('/game/') && !path.startsWith('/developers/')) return null;
  // Resolve the framework's single decoded route segment before comparing
  // the fallback digest. Reject ambiguous segment boundaries and bad escapes.
  if (/%2f/i.test(path)) return false;
  try {
    path = decodeURIComponent(path).toLowerCase().replace(/\/+$/, '');
  } catch {
    return false;
  }
  if (/[\\%?#]/.test(path) || Array.from(path).some(c => c.charCodeAt(0) < 32) || path.includes('//')) return false;
  return path.split('/', 3).join('/');
}

export function withdrawnCatalogueFallback(pathname: string) {
  const path = catalogueIdentityPath(pathname);
  if (path === null) return null;
  if (path !== false && !withdrawnPaths.has(createHash('sha256').update(path).digest('hex'))) return null;
  return denied();
}

function denied() {
  return new Response(null, {
    status: 404,
    headers: {
      'Cache-Control': 'private, no-store, max-age=0',
      'CDN-Cache-Control': 'no-store',
      'Vercel-CDN-Cache-Control': 'no-store',
    },
  });
}
