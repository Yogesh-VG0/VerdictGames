"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import AuthModal from "@/components/AuthModal";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@/lib/types";
import type { ProfileRow } from "@/lib/supabase/types";
import GradientText from "@/components/ui/GradientText";
import { Settings, AlertCircle } from "lucide-react";
import { useToast } from "@/components/ui/Toast";

const GENRE_OPTIONS = [
  "Action", "Adventure", "RPG", "Strategy", "Simulation",
  "Sports", "Racing", "Puzzle", "Horror", "FPS",
  "Platformer", "Fighting", "Survival", "Indie", "MMO",
  "Roguelike", "Sandbox", "Visual Novel", "Rhythm",
];

type EditableProfile = Pick<ProfileRow, 'id' | 'username' | 'display_name' | 'bio' | 'avatar_url' | 'favorite_genres'>;

export default function SettingsPage() {
  const { user, hasSession, refreshUser, profileThrottled, loading: authLoading } = useAuth();
  const [authOpen, setAuthOpen] = useState(false);
  const { data: profile, isLoading, refetch } = useQuery<EditableProfile>({
    queryKey: ['settings', user?.profileId],
    enabled: !!user?.profileId,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/profile/settings', { cache:'no-store', signal });
      const result = res.ok ? await res.json() : null;
      if (!result?.data || result.data.id !== user?.profileId) throw new Error('Profile unavailable');
      return result.data;
    },
  });

  if (authLoading) return <p role="status" className="py-16 text-center text-secondary">Loading your settings…</p>;
  if (!user && hasSession) return <div role="alert" className="px-4 py-16 text-center space-y-4">
    <h1 className="text-2xl font-bold">Your settings are temporarily unavailable</h1>
    <p className="text-sm text-secondary">{profileThrottled
      ? "You are still signed in. Please wait a minute before trying again."
      : "Your session is active, but we could not load your profile."}</p>
    <button type="button" onClick={() => void refreshUser()} className="rounded-xl bg-action text-action-foreground px-5 py-2.5">Try again</button>
  </div>;

  if (!user) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center space-y-4 px-4">
        <Settings aria-hidden="true" className="w-12 h-12 text-accent mx-auto" />
        <h1 className="text-2xl font-bold text-foreground">Your settings</h1>
        <p className="text-sm text-secondary max-w-md">Sign in to change your profile, avatar and favorite genres.</p>
        <button type="button" onClick={() => setAuthOpen(true)}
          className="px-6 py-2.5 rounded-xl bg-action text-action-foreground text-sm font-semibold hover:bg-action-hover transition-colors">
          Sign in
        </button>
        <AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} message="Sign in to edit your profile" />
      </div>
    );
  }

  if (isLoading) return <p role="status" className="py-16 text-center text-secondary">Loading your profile...</p>;
  if (!profile || profile.id !== user.profileId) return (
    <div role="alert" className="space-y-4 px-4 py-16 text-center">
      <h1 className="text-2xl font-bold">We couldn&apos;t load your settings</h1>
      <button type="button" onClick={() => void refetch()} className="min-h-11 rounded-xl bg-action px-5 text-action-foreground">Try again</button>
    </div>
  );

  // Unmount the entire draft, including the file input, when the account changes.
  return <SettingsEditor key={user.profileId} user={user} profile={profile} />;
}

function SettingsEditor({ user, profile }: { user: AuthUser; profile: EditableProfile }) {
  const { refreshUser } = useAuth();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const router = useRouter();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { addToast } = useToast();
  const [avatarError, setAvatarError] = useState("");

  const [displayName, setDisplayName] = useState(profile.display_name ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [favoriteGenres, setFavoriteGenres] = useState<string[]>(profile.favorite_genres ?? []);
  const [avatarPreview, setAvatarPreview] = useState(profile.avatar_url ?? "");
  const [avatarFile, setAvatarFile] = useState<{ base64: string; contentType: string } | null>(null);
  const [saved, setSaved] = useState(false);

  // Track dirty state for unsaved changes warning
  const isDirty = (
    displayName !== (profile.display_name ?? "") ||
    bio !== (profile.bio ?? "") ||
    JSON.stringify(favoriteGenres) !== JSON.stringify(profile.favorite_genres ?? []) ||
    avatarFile !== null
  );

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const saveMutation = useMutation({
    gcTime: 0,
    mutationFn: async (): Promise<EditableProfile> => {
      const res = await fetch('/api/profile/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedProfileId: user.profileId,
          display_name: displayName,
          bio,
          favorite_genres: favoriteGenres,
          ...(avatarFile && { avatar: avatarFile.base64, contentType: avatarFile.contentType }),
        }),
      });
      const result = await res.json().catch(() => null);
      if (!res.ok || result?.data?.profile?.id !== user.profileId) {
        throw new Error(result?.error ?? 'Could not save your settings. Try again.');
      }
      return result.data.profile;
    },
    onSuccess: async updated => {
      if (!mounted.current) return;
      queryClient.setQueryData(['settings', user.profileId], updated);
      void queryClient.invalidateQueries({ queryKey: ["user", user.username] });
      setAvatarPreview(updated.avatar_url ?? '');
      setAvatarFile(null); // Clear pending upload
      setSaved(true);
      addToast("Settings saved successfully!", "success");
      setTimeout(() => setSaved(false), 3000);
      // Refresh auth context so navbar/profile updates immediately
      await refreshUser();
    },
  });

  const handleAvatarChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setAvatarError('Choose a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAvatarError("Image must be under 2MB. Please choose a smaller file.");
      return;
    }
    setAvatarError("");

    const reader = new FileReader();
    reader.onerror = () => setAvatarError('Could not read this photo. Try again.');
    reader.onload = () => {
      if (!mounted.current || fileInputRef.current?.files?.[0] !== file) return;
      const result = reader.result as string;
      setAvatarPreview(result);
      // Extract base64 data
      const base64 = result.split(",")[1];
      setAvatarFile({ base64, contentType: file.type });
    };
    reader.readAsDataURL(file);
  }, []);

  const toggleGenre = (g: string) => {
    setFavoriteGenres(prev =>
      prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g]
    );
  };

  const handleBack = () => {
    // Try to go back, fallback to home if no history
    if (window.history.length > 1) {
      router.back();
    } else {
      router.push("/");
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 sm:py-8 space-y-8">
      {/* Back button + header */}
      <div className="space-y-1">
        <button
          onClick={handleBack}
          className="inline-flex items-center gap-1.5 text-sm text-secondary hover:text-foreground transition-colors mb-2 group"
        >
          <svg className="w-4 h-4 transition-transform group-hover:-translate-x-0.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
          </svg>
          Back
        </button>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-3">
          <Settings className="w-6 h-6 text-teal-500" />
          <GradientText text="Profile Settings" gradient="linear-gradient(90deg, #14b8a6 0%, #2dd4bf 25%, #5eead4 50%, #2dd4bf 75%, #14b8a6 100%)" />
        </h1>
        <p className="text-sm text-secondary mt-1">Customize how others see you on Verdict</p>
      </div>

      <fieldset disabled={saveMutation.isPending} className="min-w-0 space-y-6">
      {/* Avatar */}
      <div className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-4">
        <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">Avatar</h2>
        <div className="flex items-center gap-5">
          <div className="relative group">
            <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-border">
              {avatarPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatarPreview} alt="Avatar" width={80} height={80} className="object-cover w-full h-full" />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-accent/40 to-pixel-cyan/30 flex items-center justify-center">
                  <span className="text-2xl font-bold text-white">
                    {(displayName || user.username || "?").charAt(0).toUpperCase()}
                  </span>
                </div>
              )}
            </div>
            <button
              onClick={() => fileInputRef.current?.click()}
              className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 flex items-center justify-center transition-opacity"
            >
              <span className="text-white text-xs font-medium">Change</span>
            </button>
          </div>
          <div className="space-y-1">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="text-sm font-medium text-accent hover:text-accent-hover transition-colors"
            >
              Upload new photo
            </button>
            <p className="text-[10px] text-tertiary">Still JPG, PNG or WebP. Up to 2 MB and 16 megapixels.</p>
          </div>
          <input
            id="settings-avatar"
            name="avatar"
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleAvatarChange}
            className="hidden"
          />
        </div>
        {avatarError && (
          <div className="flex items-center gap-2 rounded-xl bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{avatarError}</span>
          </div>
        )}
      </div>

      {/* Profile Info */}
      <div className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-5">
        <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">Profile Info</h2>

        <div>
          <label htmlFor="settings-display-name" className="block text-xs font-medium text-secondary mb-1.5">Display Name</label>
          <input
            id="settings-display-name"
            name="displayName"
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            maxLength={50}
            placeholder="Your display name"
            className="w-full rounded-xl bg-surface-2 border border-border px-4 py-2.5 text-sm text-foreground placeholder:text-tertiary focus:border-accent focus:outline-none transition-colors"
          />
          <p className="text-right text-[10px] text-tertiary mt-1">{displayName.length}/50</p>
        </div>

        <div>
          <label htmlFor="settings-bio" className="block text-xs font-medium text-secondary mb-1.5">Bio</label>
          <textarea
            id="settings-bio"
            name="bio"
            value={bio}
            onChange={e => setBio(e.target.value)}
            maxLength={250}
            rows={3}
            placeholder="Tell other gamers about yourself..."
            className="w-full rounded-xl bg-surface-2 border border-border px-4 py-2.5 text-sm text-foreground placeholder:text-tertiary focus:border-accent focus:outline-none transition-colors resize-none"
          />
          <p className="text-right text-[10px] text-tertiary mt-1">{bio.length}/250</p>
        </div>
      </div>

      {/* Favorite Genres */}
      <div className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">Favorite Genres</h2>
          <p className="text-xs text-tertiary mt-0.5">Select genres you enjoy — they&apos;ll appear as badges on your profile.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {GENRE_OPTIONS.map(g => (
            <button
              key={g}
              type="button"
              aria-pressed={favoriteGenres.includes(g)}
              onClick={() => toggleGenre(g)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                favoriteGenres.includes(g)
                  ? "bg-accent/20 border-accent/40 text-accent"
                  : "bg-surface-2 border-border text-tertiary hover:text-secondary"
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      </fieldset>

      {/* Save */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending || !isDirty}
          className="px-6 py-2.5 rounded-xl bg-action text-action-foreground font-medium text-sm hover:bg-action-hover transition-colors disabled:opacity-50"
        >
          {saveMutation.isPending ? "Saving..." : "Save Changes"}
        </button>
        <button
          onClick={() => router.push(`/profile/${user.username}`)}
          className="px-6 py-2.5 rounded-xl border border-border text-secondary text-sm font-medium hover:text-foreground hover:border-border-hover transition-colors"
        >
          View Profile
        </button>
        {saved && !isDirty && (
          <span role="status" className="text-sm text-success font-medium animate-fade-in">✓ Saved!</span>
        )}
        {saveMutation.isError && (
          <span role="alert" className="text-sm text-danger">{saveMutation.error.message}</span>
        )}
      </div>

      <section className="space-y-2 rounded-2xl border border-border bg-surface p-5 sm:p-6">
        <h2 className="font-semibold text-foreground">Password</h2>
        <p className="text-sm text-secondary">Verify your email, then choose a new password. You’ll return Home after saving.</p>
        <Link href="/reset-password?verify=1" prefetch={false} className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-medium hover:bg-surface-2">
          Set a new password
        </Link>
      </section>

      {/* Danger Zone */}
      <div className="rounded-2xl border border-danger/20 bg-danger/5 p-5 sm:p-6 space-y-3">
        <h2 className="text-sm font-bold text-danger uppercase tracking-wider">Account deletion</h2>
        <p className="text-xs text-secondary leading-relaxed">
          To request removal of your account and associated data, email support@verdict.games from your account email. We will verify ownership before processing the request. Opening an email does not delete your account.
        </p>
        <a
          href="mailto:support@verdict.games?subject=Verdict%20Games%20account%20deletion%20request"
          className="px-4 py-2 rounded-xl border border-danger/30 text-danger text-sm font-medium hover:bg-danger/10 transition-colors"
        >
          Request account deletion by email
        </a>
      </div>
    </div>
  );
}
