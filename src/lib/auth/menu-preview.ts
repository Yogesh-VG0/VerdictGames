import type { AuthUser } from '@/lib/types';

export type MenuPreview = Pick<AuthUser, 'displayName' | 'username' | 'avatar'>;
const key = 'vg-menu-preview';

// Presentation only. Never reconstruct a user, role or permission from storage.
export function menuPreview(id: string | null, profile?: AuthUser): MenuPreview | null {
  try {
    if (id && profile?.id === id) {
      const { displayName, username, avatar } = profile;
      sessionStorage.setItem(key, JSON.stringify([id, displayName, username, avatar]));
    }
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (id && Array.isArray(value) && value.length === 4 && value[0] === id &&
        value.every(x => typeof x === 'string')) {
      return { displayName: value[1], username: value[2], avatar: value[3] };
    }
    sessionStorage.removeItem(key);
  } catch { /* A blocked storage API must not affect authentication. */ }
  return null;
}
