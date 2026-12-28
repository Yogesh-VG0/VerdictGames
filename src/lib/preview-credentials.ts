// Vercel Deployment Protection needs its own same-origin browser cookie.
// Keep public sites, server requests and unrelated hosts credential-free.
export function previewCredentials(): RequestCredentials {
  return typeof location !== 'undefined' &&
    /^https:\/\/verdict-games-[a-z0-9-]+-verdict-games-team[.]vercel[.]app$/.test(location.origin)
    ? 'same-origin' : 'omit';
}
