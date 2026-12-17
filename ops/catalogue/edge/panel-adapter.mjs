// Only used in the isolated public panel build. Never emulate auth or cache
// across requests. Visibility and expiry are enforced by the signed Worker.
export const NextResponse=Response;
export const unstable_cache=fn=>fn;
export async function getAuthSupabase(){throw Error('Private session required')}
export async function getCurrentUser(){throw Error('Private session required')}
export function getServerSupabase(){throw Error('No service role in public panels')}
