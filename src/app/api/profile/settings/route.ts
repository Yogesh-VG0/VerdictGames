import type { NextRequest } from 'next/server';
import { jsonPrivateOk, jsonError, jsonUnavailable } from '@/lib/api/response';
import { getServerSupabase } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/supabase/auth';
import type { ProfileRow } from '@/lib/supabase/types';

const fields = 'id, username, display_name, bio, avatar_url, favorite_genres';
const unavailable = () => jsonUnavailable('Your settings are temporarily unavailable. Please try again.');
const invalid = () => jsonError('Check your profile fields and try again.', 400);
const imageLimit = 2 * 1024 * 1024;
type Changes = Partial<Pick<ProfileRow, 'display_name' | 'bio' | 'favorite_genres' | 'avatar_url'>>;

// Never fetch the public activity feed, counts or other accounts for the editor.
export async function GET() {
  try {
    const user = await getCurrentUser({ strict:true });
    if (!user) return jsonError('Sign in to view settings.', 401);
    const { data, error } = await getServerSupabase().from('profiles').select(fields)
      .eq('id', user.profileId).single();
    if (error || !data) return unavailable();
    return jsonPrivateOk(data);
  } catch {
    return unavailable();
  }
}

async function prepareAvatar(value: unknown, mime: unknown) {
  if (typeof value !== 'string' || !value || value.length > 4 * Math.ceil(imageLimit / 3)) return null;
  const input = Buffer.from(value, 'base64');
  if (input.length > imageLimit || input.toString('base64') !== value) return null;
  const format = mime === 'image/jpeg' && input[0] === 255 && input[1] === 216 && input[2] === 255 ? 'jpeg'
    : mime === 'image/png' && input.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png'
    : mime === 'image/webp' && input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP' ? 'webp'
    : null;
  if (!format) return null;
  const { default: sharp } = await import('sharp');
  try {
    const image = sharp(input, { limitInputPixels: 16_777_216 });
    const meta = await image.metadata();
    if (meta.format !== format || (meta.pages ?? 1) > 1) return null;
    // Re-encode a bounded still image without camera or location metadata.
    return await image.rotate().resize(512, 512, { fit:'inside', withoutEnlargement:true }).webp().toBuffer();
  } catch {
    return null;
  }
}

async function save(request: NextRequest, avatarOnly: boolean) {
  try {
    const user = await getCurrentUser({ strict:true });
    if (!user) return jsonError('Sign in to change settings.', 401);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid();
    // This is a precondition only. The verified session selects the row and storage key.
    if (body.expectedProfileId !== user.profileId) {
      return jsonError('Your account changed. Reload settings before saving.', 409);
    }
    if ('avatar_url' in body) return invalid();
    const updates: Changes = {};
    if (!avatarOnly) {
      for (const key of ['display_name', 'bio'] as const) {
        if (!(key in body)) continue;
        const text = body[key];
        if (typeof text !== 'string' || text.includes('\0') || text.length > (key === 'bio' ? 1000 : 100)) return invalid();
        updates[key] = text;
      }
      const genres: unknown = body.favorite_genres;
      if (genres !== undefined) {
        if (!Array.isArray(genres) || genres.length > 20 ||
          genres.some(g => typeof g !== 'string' || !g.trim() || g.length > 80 || g.includes('\0'))) return invalid();
        updates.favorite_genres = genres;
      }
    }

    const db = getServerSupabase();
    if (avatarOnly || 'avatar' in body || 'contentType' in body) {
      const image = await prepareAvatar(body.avatar, body.contentType);
      if (!image) return jsonError('Choose a still JPEG, PNG or WebP image up to 2 MB and 16 megapixels.', 400);
      const bucket = db.storage.from(process.env.SUPABASE_AVATAR_BUCKET ?? 'avatars');
      const path = user.id + '.webp';
      const upload = await bucket.upload(path, image, { contentType:'image/webp', upsert:true });
      if (upload.error) return unavailable();
      updates.avatar_url = bucket.getPublicUrl(path).data.publicUrl + '?v=' + Date.now();
    }
    if (!Object.keys(updates).length) return invalid();
    const query = db.from('profiles').update(updates).eq('id', user.profileId);
    // Recheck ownership at write time, including verified legacy profiles.
    const own = user.profileId === user.id ? query.or('auth_id.is.null,auth_id.eq.' + user.id) : query.eq('auth_id', user.id);
    const { data, error } = await own.select(fields).single();
    if (error || !data) return unavailable();
    return jsonPrivateOk({ profile:data, avatarUrl:updates.avatar_url });
  } catch {
    return unavailable();
  }
}

export function PATCH(request: NextRequest) { return save(request, false); }
export function POST(request: NextRequest) { return save(request, true); }
