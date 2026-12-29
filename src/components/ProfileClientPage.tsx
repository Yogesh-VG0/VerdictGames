"use client";

import { useState } from "react";
import type { User } from "@/lib/types";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getUserProfile, getUserReviews, readFollow, toggleFollow, getCuratedLists } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { formatDate } from "@/lib/utils";
import ReviewCard from "@/components/ReviewCard";
import PixelBadge from "@/components/ui/PixelBadge";
import PixelButton from "@/components/ui/PixelButton";
import Tabs from "@/components/ui/Tabs";
import AuthModal from "@/components/AuthModal";
import { Skeleton } from "@/components/ui/Skeleton";
import UserAvatar from "@/components/UserAvatar";
import { UserX, PenLine, List, BookOpen, Star, Pencil } from "lucide-react";

interface Props {
  username: string;
  initialUser: User;
}

export default function ProfileClientPage({ username, initialUser }: Props) {
  const { user: currentUser, hasSession, loading: authLoading, refreshUser, profileThrottled } = useAuth();
  const queryClient = useQueryClient();
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [tab, setTab] = useState("activity");
  const { data: user, isLoading, isError, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["user", username],
    queryFn: ({ signal }) => getUserProfile(username, signal),
    retry: false,
    initialData: initialUser,
    initialDataUpdatedAt: 0,
  });

  const { data: reviews, isLoading: reviewsLoading, isError: reviewsError, refetch: retryReviews } = useQuery({
    queryKey: ["userReviews", username, currentUser?.id ?? null],
    queryFn: ({ signal }) => getUserReviews(username, signal),
    retry: false,
    enabled: !!user && tab === "reviews",
  });

  const { data: allLists, isLoading: listsLoading, isError: listsError, refetch: retryLists } = useQuery({
    queryKey: ["lists", 'owner', user?.id],
    queryFn: () => getCuratedLists(user?.id),
    enabled: !!user && tab === "lists",
    retry: false,
  });
  const userLists = (allLists ?? []).filter(
    (l) => l.isPublic && l.ownerId === user?.id
  );

  const viewer = currentUser?.profileId;
  const target = user?.id;
  const isOwnProfile = !!viewer && viewer === target;
  const followKey = ["follow", viewer, target] as const;
  const relationship = useQuery({
    queryKey: followKey,
    queryFn: ({ signal }) => readFollow(target!, viewer!, signal),
    enabled: !!viewer && !!target && !isOwnProfile,
    retry: false,
    gcTime: 0,
  });
  const followMutation = useMutation({
    mutationKey: followKey,
    mutationFn: (action: "follow" | "unfollow") => toggleFollow(target!, viewer!, action),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["user", username] });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: followKey }),
  });

  if (isLoading) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
        <div className="flex items-center gap-4">
          <Skeleton className="w-20 h-20 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-4 w-60" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-20 rounded-2xl" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center space-y-4">
        <UserX className="w-10 h-10 text-accent" />
        <h2 className="text-xl font-bold text-foreground">User not found</h2>
        <p className="text-sm text-secondary">
          This profile doesn&apos;t exist.
        </p>
        <Link href="/" prefetch={false}>
          <PixelButton as="span" variant="secondary">Back to Home</PixelButton>
        </Link>
      </div>
    );
  }

  const tabs = [
    {
      id: "activity",
      label: "Activity",
      content: (
        <div className="space-y-3">
          {isError ? (
            <p role="status" className="text-secondary text-sm text-center py-8">
              Activity is unavailable and profile counts may be out of date.{" "}
              <button type="button" className="text-accent underline" onClick={() => void refetch()}>Retry</button>
            </p>
          ) : !dataUpdatedAt ? (
            <p role="status" className="text-secondary text-sm text-center py-8">Loading activity...</p>
          ) : user.recentActivity.length > 0 ? (
            user.recentActivity.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 text-sm py-2 border-b border-border last:border-0"
              >
                <span className="text-accent opacity-70">
                  {item.type === "review" ? <PenLine className="w-4 h-4" /> : item.type === "list" ? <List className="w-4 h-4" /> : item.type === "library" ? <BookOpen className="w-4 h-4" /> : <Star className="w-4 h-4" />}
                </span>
                <div className="flex-1 min-w-0">
                  {item.type === "review" && (
                    <p className="text-foreground">
                      Reviewed{" "}
                      <Link
                        href={`/game/${item.gameSlug}`}
                        prefetch={false}
                        className="text-accent hover:text-accent-hover font-medium"
                      >
                        {item.gameTitle}
                      </Link>
                      {item.rating != null && (
                        <span className="text-secondary"> — {item.rating}/100</span>
                      )}
                    </p>
                  )}
                  {item.type === "list" && (
                    <p className="text-foreground">
                      Created list{" "}
                      <Link
                        href={`/lists/${item.listSlug}`}
                        prefetch={false}
                        className="text-accent hover:text-accent-hover font-medium"
                      >
                        {item.listTitle}
                      </Link>
                    </p>
                  )}
                  {item.type === "rating" && (
                    <p className="text-foreground">
                      Rated{" "}
                      <Link
                        href={`/game/${item.gameSlug}`}
                        prefetch={false}
                        className="text-accent hover:text-accent-hover font-medium"
                      >
                        {item.gameTitle}
                      </Link>
                      <span className="text-secondary"> — {item.rating}/100</span>
                    </p>
                  )}
                  {item.type === "library" && (
                    <p className="text-foreground">
                      Added{" "}
                      <Link href={`/game/${item.gameSlug}`} prefetch={false} className="text-accent hover:underline">
                        {item.gameTitle}
                      </Link>{" "}
                      to their library
                    </p>
                  )}
                  <time className="text-xs text-tertiary">
                    {formatDate(item.createdAt)}
                  </time>
                </div>
              </div>
            ))
          ) : (
            <p className="text-secondary text-sm text-center py-8">
              No recent activity.
            </p>
          )}
        </div>
      ),
    },
    {
      id: "reviews",
      label: "Reviews",
      content: (
        <div className="space-y-4">
          {reviewsLoading ? (
            <p role="status" className="text-secondary text-sm text-center py-8">Loading reviews…</p>
          ) : reviewsError ? (
            <p role="status" className="text-secondary text-sm text-center py-8">
              Reviews are temporarily unavailable.{" "}
              <button type="button" className="text-accent underline" onClick={() => void retryReviews()}>Retry</button>
            </p>
          ) : reviews && reviews.length > 0 ? (
            reviews.map((review) => (
              <ReviewCard key={review.id} review={review} />
            ))
          ) : (
            <p className="text-secondary text-sm text-center py-8">
              No reviews yet.
            </p>
          )}
        </div>
      ),
    },
    {
      id: "lists",
      label: "Lists",
      content: (
        <div className="space-y-3">
          {listsLoading ? (
            <p role="status" className="text-secondary text-sm text-center py-8">Loading lists...</p>
          ) : listsError ? (
            <p role="status" className="text-secondary text-sm text-center py-8">
              Lists are temporarily unavailable.{" "}
              <button type="button" className="text-accent underline" onClick={() => void retryLists()}>Retry</button>
            </p>
          ) : userLists.length > 0 ? (
            userLists.map((list) => (
              <Link
                key={list.id}
                href={`/lists/${list.slug}`}
                prefetch={false}
                className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3 hover:border-accent/30 hover:bg-surface-2 transition-all group"
              >
                <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
                  <List className="w-5 h-5 text-accent" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground group-hover:text-accent transition-colors truncate">
                    {list.title}
                  </p>
                  <p className="text-[10px] text-tertiary">
                    {list.gameCount} {list.gameCount === 1 ? "game" : "games"}
                    {list.tags.length > 0 && ` \u00b7 ${list.tags.slice(0, 2).join(", ")}`}
                  </p>
                </div>
              </Link>
            ))
          ) : (
            <p className="text-secondary text-sm text-center py-8">
              No lists created yet.
            </p>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
      {/* Profile header */}
      <div className="flex items-start gap-4 md:gap-6">
        <UserAvatar src={user.avatar} displayName={user.displayName} size="xl" className="md:w-24 md:h-24 md:text-3xl" />
        <div className="space-y-1.5 flex-1 min-w-0 [overflow-wrap:anywhere]">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-xl md:text-2xl font-bold text-foreground">
              {user.displayName}
            </h1>
            {isOwnProfile ? (
              <Link prefetch={false}
                href="/settings"
                className="px-3 py-1 rounded-lg text-xs font-medium bg-surface-2 border border-border text-secondary hover:text-foreground hover:border-border-hover transition-all"
              >
                <Pencil className="w-3 h-3 inline mr-1" /> Edit Profile
              </Link>
            ) : (
              <button
                onClick={() => {
                  if (!currentUser) {
                    if (hasSession) void refreshUser();
                    else setAuthModalOpen(true);
                    return;
                  }
                  if (relationship.isError) {
                    void relationship.refetch();
                    return;
                  }
                  followMutation.mutate(relationship.data ? "unfollow" : "follow");
                }}
                disabled={authLoading || followMutation.isPending || (!!viewer && relationship.isFetching)}
                className="px-3 py-1 rounded-lg text-xs font-medium bg-accent/10 border border-accent/30 text-accent hover:bg-accent/20 transition-all disabled:opacity-50"
              >
                {authLoading ? "Checking..." : followMutation.isPending ? "Saving..." :
                  !viewer && hasSession ? (profileThrottled ? "Retry in a minute" : "Retry account") : !viewer ? "Follow" :
                  relationship.isFetching ? "Checking..." : relationship.isError ? "Retry follow status" :
                  relationship.data ? "Unfollow" : "Follow"}
              </button>
            )}
          </div>
          {followMutation.isError && (
            <p role="alert" className="text-sm text-secondary">Could not confirm the change. Check your account and try again.</p>
          )}
          <p className="text-xs text-tertiary">@{user.username}</p>
          <p className="text-sm text-secondary">{user.bio}</p>
          {/* Follower/Following counts */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs pt-1">
            <span className="text-secondary">
              <span className="font-bold text-foreground">{user.followerCount ?? 0}</span> {user.followerCount === 1 ? "follower" : "followers"}
            </span>
            <span className="text-secondary">
              <span className="font-bold text-foreground">{user.followingCount ?? 0}</span> following
            </span>
            {user.libraryCount != null && user.libraryCount > 0 && (
              <span className="text-secondary">
                <span className="font-bold text-foreground">{user.libraryCount}</span> in library
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1 pt-1">
            {user.favoriteGenres.map((g) => (
              <PixelBadge key={g} variant="muted" size="sm">
                {g}
              </PixelBadge>
            ))}
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Reviews", value: user.gamesReviewed },
          { label: "Lists", value: user.listsCreated },
          { label: "Member since", value: formatDate(user.joinedAt) },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-2xl border border-border bg-surface p-3 text-center"
          >
            <p className="text-lg font-bold text-foreground">{stat.value}</p>
            <p className="text-[10px] text-tertiary uppercase tracking-wider">
              {stat.label}
            </p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Player profile" />

      {/* Auth Modal */}
      <AuthModal isOpen={authModalOpen} onClose={() => setAuthModalOpen(false)} />
    </div>
  );
}
