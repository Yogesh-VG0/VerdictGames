"use client";

import { finishAuthNavigation, openDynamicPage } from '@/lib/catalogue-navigation';
import Link from "next/link";
import { useRef, useState, useEffect, useCallback, useSyncExternalStore, type KeyboardEvent as ReactKbEvent } from "react";
import { useRouter, usePathname } from "next/navigation";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  Home, Search, Flame, Sparkles, CalendarDays,
  Star, List, User, BookOpen, Settings, Scale, Newspaper, Building2,
  ShieldCheck, LogOut, ChevronDown, X, Menu,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";
import dynamic from "next/dynamic";
import SafeImage from "@/components/ui/SafeImage";
import UserAvatar from "./UserAvatar";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import { BROWSE_QUERY_EVENT, buildSearchPagePath, normalizeSearchGamesState, parseSearchPageState, SITE_SEARCH_EVENT } from "@/lib/search";

const SearchSuggestions = dynamic(() => import('./SearchSuggestions'), { ssr: false });
const AuthModal = dynamic(() => import("./AuthModal"), { ssr: false });

const subscribeClientReady = () => () => {};

export default function NavbarTop() {
  const reducedMotion = useReducedMotion();
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [suggesting, setSuggesting] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [signOutState, setSignOutState] = useState<"idle" | "pending" | "failed">("idle");
  const inputRef = useRef<HTMLInputElement>(null);
  const { user, preview, signOut, hasSession, loading: authLoading } = useAuth();
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const mobileSearchButtonRef = useRef<HTMLButtonElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const sidebarCloseButtonRef = useRef<HTMLButtonElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const canAccessAdmin = user?.role === "admin";
  const signOutDialogRef = useRef<HTMLDivElement>(null);
  const signOutCancelButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (pathname !== '/search') return;
    const sync = () => setQuery(parseSearchPageState(new URLSearchParams(window.location.search)).games.query);
    window.addEventListener(BROWSE_QUERY_EVENT, sync);
    queueMicrotask(sync);
    return () => window.removeEventListener(BROWSE_QUERY_EVENT, sync);
  }, [pathname]);
  const lastSignOutTriggerRef = useRef<HTMLElement | null>(null);
  const mobileSearchWasOpen = useRef(false);
  const sidebarWasOpen = useRef(false);
  const signOutConfirmWasOpen = useRef(false);
  const navReady = useSyncExternalStore(subscribeClientReady, () => true, () => false);

  // Close dropdown on outside click
  useEffect(() => {
    if (!profileDropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setProfileDropdownOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setProfileDropdownOpen(false);
        profileButtonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [profileDropdownOpen]);

  // Close dropdown on route change
  const closeDropdown = useCallback(() => setProfileDropdownOpen(false), []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    closeDropdown();
  }, [pathname, closeDropdown]);

  const navLinks = [
    { href: "/", label: "Home", icon: <Home className="w-4 h-4" /> },
    { href: "/explore", label: "Explore", icon: <Sparkles className="w-4 h-4" /> },
    { href: "/search", label: "Browse", icon: <Flame className="w-4 h-4" /> },
    ...(process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' ? [
      { href: "/developers", label: "Developers", icon: <Building2 className="w-4 h-4" /> },
    ] : []),
    { href: "/calendar", label: "Calendar", icon: <CalendarDays className="w-4 h-4" /> },
    { href: "/reviews", label: "Reviews", icon: <Star className="w-4 h-4" /> },
    { href: "/lists", label: "Lists", icon: <List className="w-4 h-4" /> },
  ];

  const menuLinks = [...navLinks,
    { href: '/compare', label: 'Compare games', icon: <Scale size={17} /> },
    { href: '/news', label: 'Gaming news', icon: <Newspaper size={17} /> },
  ];

  const isNavLinkActive = useCallback((href: string) => {
    if (!navReady) {
      return false;
    }

    if (href === "/") {
      return pathname === "/";
    }

    return pathname.startsWith(href);
  }, [navReady, pathname]);

  const getFocusableElements = useCallback((container: HTMLElement | null) => {
    if (!container) return [];

    return Array.from(
      container.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
  }, []);

  const handleSignOut = useCallback((trigger?: HTMLElement | null) => {
    if (trigger && dropdownRef.current?.contains(trigger)) {
      lastSignOutTriggerRef.current = profileButtonRef.current;
      setProfileDropdownOpen(false);
    } else if (trigger && sidebarRef.current?.contains(trigger)) {
      lastSignOutTriggerRef.current = sidebarCloseButtonRef.current;
    } else {
      lastSignOutTriggerRef.current = trigger ?? null;
    }

    setSignOutState("idle");
    setSignOutConfirmOpen(true);
  }, []);

  const confirmSignOut = useCallback(async () => {
    if (signOutState === "pending") return;
    setSignOutState("pending");
    if (!await signOut()) {
      setSignOutState("failed");
      return;
    }
    setSignOutState("idle");
    setSignOutConfirmOpen(false);
    setSidebarOpen(false);
    setProfileDropdownOpen(false);
    finishAuthNavigation(router, 'logout');
  }, [router, signOut, signOutState]);

  // Body scroll lock for sidebar
  useEffect(() => {
    if (sidebarOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [sidebarOpen]);

  useEffect(() => {
    if (mobileSearchOpen) {
      mobileSearchInputRef.current?.focus();
    } else if (mobileSearchWasOpen.current) {
      mobileSearchButtonRef.current?.focus();
    }

    mobileSearchWasOpen.current = mobileSearchOpen;
  }, [mobileSearchOpen]);

  useEffect(() => {
    if (sidebarOpen) {
      sidebarCloseButtonRef.current?.focus();
    } else if (sidebarWasOpen.current) {
      menuButtonRef.current?.focus();
    }

    sidebarWasOpen.current = sidebarOpen;
  }, [sidebarOpen]);

  useEffect(() => {
    if (profileDropdownOpen) {
      const [firstFocusable] = getFocusableElements(profileMenuRef.current);
      firstFocusable?.focus();
    }
  }, [getFocusableElements, profileDropdownOpen]);

  useEffect(() => {
    if (signOutConfirmOpen) {
      signOutCancelButtonRef.current?.focus();
    } else if (signOutConfirmWasOpen.current) {
      lastSignOutTriggerRef.current?.focus();
    }

    signOutConfirmWasOpen.current = signOutConfirmOpen;
  }, [signOutConfirmOpen]);

  // Focus trap helper
  const trapFocus = useCallback((e: ReactKbEvent<HTMLElement>, containerRef: React.RefObject<HTMLDivElement | null>) => {
    if (e.key === "Escape") return; // let escape handlers run
    if (e.key !== "Tab" || !containerRef.current) return;
    const focusable = getFocusableElements(containerRef.current);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }, [getFocusableElements]);

  const handleProfileButtonKeyDown = useCallback((e: ReactKbEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setProfileDropdownOpen(true);
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      setProfileDropdownOpen(false);
    }
  }, []);

  const handleProfileMenuKeyDown = useCallback((e: ReactKbEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setProfileDropdownOpen(false);
      profileButtonRef.current?.focus();
      return;
    }

    const focusable = getFocusableElements(profileMenuRef.current);
    if (focusable.length === 0) return;

    if (e.key === "Home") {
      e.preventDefault();
      focusable[0]?.focus();
      return;
    }

    if (e.key === "End") {
      e.preventDefault();
      focusable[focusable.length - 1]?.focus();
      return;
    }

    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;

    e.preventDefault();
    const currentIndex = focusable.findIndex((element) => element === document.activeElement);
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? delta === 1
          ? 0
          : focusable.length - 1
        : (currentIndex + delta + focusable.length) % focusable.length;

    focusable[nextIndex]?.focus();
  }, [getFocusableElements]);

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSuggesting('');
    const games = normalizeSearchGamesState({ query });
    if (pathname === '/search') window.dispatchEvent(new CustomEvent(SITE_SEARCH_EVENT, { detail: games.query }));
    else if (games.query) openDynamicPage(router, buildSearchPagePath({ browseTab: 'games', games }));
    setMobileSearchOpen(false);
  }


  return (
    <>
      {/* ── Mobile header ── */}
      <header className="sticky top-0 z-50 min-[1100px]:hidden bg-background/95 backdrop-blur-xl border-b border-border">
        <div className="flex items-center justify-between px-2 min-[360px]:px-4 h-14">
          <Link href="/" aria-label="Verdict.games home" prefetch={false} className="flex min-w-0 items-center gap-1 min-[360px]:gap-2.5 group">
            <SafeImage
              src="/icon-192.png"
              unoptimized
              alt="Verdict Games"
              width={44}
              height={44}
              className="h-8 w-8 shrink-0 min-[360px]:h-10 min-[360px]:w-10 rounded-lg drop-shadow-lg"
              loading="eager"
              fetchPriority="low"
            />
            <span aria-hidden="true" className="truncate font-bold text-base min-[360px]:text-lg tracking-tight text-foreground">
              Verdict<span className="text-accent">.games</span>
            </span>
          </Link>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {!user && !hasSession && !authLoading && <button type="button" onClick={() => setAuthModalOpen(true)} className="hidden sm:block px-3 py-2 rounded-xl text-sm font-medium text-foreground border border-border">Sign In</button>}
            <motion.button
              ref={mobileSearchButtonRef}
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                const browseSearch = pathname === '/search' && document.getElementById('search-games-query');
                if (browseSearch) browseSearch.focus();
                else setMobileSearchOpen((open) => !open);
              }}
              className="w-11 h-11 rounded-xl bg-surface-2 border border-border flex items-center justify-center text-secondary hover:text-foreground transition-colors"
              aria-controls="mobile-search-panel"
              aria-expanded={mobileSearchOpen}
              aria-label={mobileSearchOpen ? "Close search" : "Open search"}
            >
              <Search className="w-4 h-4" />
            </motion.button>
            <ThemeToggle />
            <motion.button
              ref={menuButtonRef}
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => setSidebarOpen((open) => !open)}
              className="w-11 h-11 rounded-xl bg-surface-2 border border-border flex items-center justify-center text-secondary hover:text-foreground transition-colors"
              aria-controls="mobile-navigation-drawer"
              aria-expanded={sidebarOpen}
              aria-haspopup="dialog"
              aria-label={sidebarOpen ? "Close menu" : "Open menu"}
            >
              <Menu className="w-4 h-4" />
            </motion.button>
          </div>
        </div>
        {/* Mobile search dropdown — click outside to close */}
        <AnimatePresence>
          {mobileSearchOpen && (
            <>
              {/* Invisible backdrop to catch outside clicks */}
              <div className="fixed inset-0 z-[39]" onClick={() => setMobileSearchOpen(false)} />
              <motion.div
                id="mobile-search-panel"
                initial={false}
                className="border-t border-border relative z-[40]"
              >
                <form onSubmit={handleSearch} role="search" aria-label="Site search" className="relative px-4 py-3">
                  <input
                    id="mobile-site-search"
                    name="query"
                    ref={mobileSearchInputRef}
                    type="search"
                    value={query}
                    onChange={event => { setQuery(event.target.value); setSuggesting(event.target.id); }}
                    onFocus={event => setSuggesting(event.currentTarget.id)}
                    onBlur={() => setSuggesting('')}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setMobileSearchOpen(false);
                      }
                    }}
                    placeholder="Search games..."
                    aria-label="Search games"
                    className="w-full h-10 px-4 text-sm rounded-xl bg-surface-2 border border-border text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all"
                  />
                  {suggesting === "mobile-site-search" && query.trim().length >= 2 && (
                    <SearchSuggestions key={query} inputId="mobile-site-search" query={query} close={() => { setSuggesting(''); setMobileSearchOpen(false); }} />
                  )}
                </form>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </header>

      {/* ── Mobile Sidebar Drawer ── */}
      <AnimatePresence>
        {sidebarOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reducedMotion ? undefined : { opacity: 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.18 }}
              className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm min-[1100px]:hidden"
              onClick={() => setSidebarOpen(false)}
            />
            {/* Drawer */}
            <motion.div
              ref={sidebarRef}
              id="mobile-navigation-drawer"
              role="dialog"
              aria-modal="true"
              aria-labelledby="mobile-navigation-title"
              onKeyDown={(e) => {
                if (e.key === "Escape") setSidebarOpen(false);
                trapFocus(e, sidebarRef);
              }}
              initial={reducedMotion ? false : { x: "100%" }}
              animate={{ x: 0 }}
              exit={reducedMotion ? undefined : { x: "100%" }}
              transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.32, 0.72, 0, 1] }}
              className="fixed top-0 right-0 bottom-0 z-[61] w-72 bg-background border-l border-border overflow-y-auto min-[1100px]:hidden"
            >
              {/* Header */}
              <div className="flex items-center justify-between px-2 min-[360px]:px-4 h-14 border-b border-border">
                <span id="mobile-navigation-title" className="font-bold text-foreground">Menu</span>
                <button
                  ref={sidebarCloseButtonRef}
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                  aria-label="Close menu"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* User section */}
              {user ? (
                <Link
                  href={`/profile/${user.username}`}
                  prefetch={false}
                  onClick={() => setSidebarOpen(false)}
                  className="block px-4 py-4 border-b border-border hover:bg-surface-2 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <UserAvatar src={user.avatar} displayName={user.displayName} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-foreground truncate">{user.displayName}</p>
                      <p className="text-[11px] text-tertiary truncate">@{user.username}</p>
                    </div>
                    <ChevronDown className="w-3.5 h-3.5 text-tertiary -rotate-90 shrink-0" />
                  </div>
                </Link>
              ) : authLoading ? (
                <div aria-busy="true" aria-label="Loading profile" className="flex h-[73px] items-center gap-3 border-b border-border px-4">
                  {preview ? <><UserAvatar src={preview.avatar} displayName={preview.displayName} size="md" />
                    <span className="truncate">{preview.displayName}<small className="block">@{preview.username}</small></span></>
                    : <span className="size-10 rounded-full bg-surface-2" />}
                </div>
              ) : hasSession ? (
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
                  <Link href="/settings" prefetch={false} onClick={() => setSidebarOpen(false)}
                    className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">Account</Link>
                  <button type="button" onClick={event => handleSignOut(event.currentTarget)}
                    className="min-h-11 px-3 text-sm text-foreground">Sign Out</button>
                </div>
              ) : (
                <div className="px-4 py-4 border-b border-border">
                  <button
                    onClick={() => { setSidebarOpen(false); setAuthModalOpen(true); }}
                    className="w-full px-4 py-2.5 rounded-xl text-sm font-medium bg-action text-action-foreground hover:bg-action-hover transition-colors"
                  >
                    Sign In
                  </button>
                </div>
              )}

              {/* Navigation links */}
              <div className="py-2">
                {menuLinks.map((link) => {
                  const isActive = isNavLinkActive(link.href);
                  return (
                    <Link
                      key={link.href + link.label}
                      href={link.href}
                      prefetch={false}
                      onClick={() => setSidebarOpen(false)}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "flex min-h-11 items-center gap-3 px-4 py-2.5 text-sm transition-colors",
                        isActive
                          ? "text-accent bg-accent/5 font-medium"
                          : "text-secondary hover:text-foreground hover:bg-surface-2"
                      )}
                    >
                      <span className="w-5 flex justify-center opacity-70">{link.icon}</span>
                      {link.label}
                    </Link>
                  );
                })}
              </div>

              {/* User-specific links */}
              {user && (
                <div className="py-2 border-t border-border">
                  <p className="px-4 py-2 text-[10px] uppercase tracking-wider text-tertiary font-medium">Account</p>
                  <Link href={`/profile/${user.username}`} prefetch={false} onClick={() => setSidebarOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors">
                    <User className="w-4 h-4 opacity-70" /> Profile
                  </Link>
                  <Link href="/library" prefetch={false} onClick={() => setSidebarOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors">
                    <BookOpen className="w-4 h-4 opacity-70" /> Library
                  </Link>
                  <Link href="/settings" prefetch={false} onClick={() => setSidebarOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors">
                    <Settings className="w-4 h-4 opacity-70" /> Settings
                  </Link>
                  {canAccessAdmin && (
                    <Link href="/admin" prefetch={false} onClick={() => setSidebarOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors">
                      <ShieldCheck className="w-4 h-4 opacity-70" /> Admin
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={(e) => handleSignOut(e.currentTarget)}
                    className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-danger hover:bg-danger/5 transition-colors"
                  >
                    <LogOut className="w-4 h-4 opacity-70" /> Sign Out
                  </button>
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ── Desktop navbar ── */}
      <header className="sticky top-0 z-50 hidden min-[1100px]:block bg-background/95 backdrop-blur-xl border-b border-border">
        <nav aria-label="Primary navigation" className="flex items-center gap-2 px-4 h-14 max-w-[1400px] mx-auto">
          {/* Logo */}
          <Link href="/" aria-label="Verdict.games home" prefetch={false} className="shrink-0 flex items-center gap-3 pl-3 group">
            <SafeImage
              src="/icon-192.png"
              unoptimized
              alt="Verdict Games"
              width={48}
              height={48}
              className="h-10 w-10 rounded-lg drop-shadow-lg"
              loading="eager"
              fetchPriority="low"
            />
            <span aria-hidden="true" className="font-bold text-lg tracking-tight text-foreground">
              Verdict<span className="text-accent">.games</span>
            </span>
          </Link>

          {/* Spacer */}
          <div className="flex-1" />

          {/* Nav links */}
          <div className="flex items-center gap-1">
            {navLinks.map((link) => {
              const isActive = isNavLinkActive(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  prefetch={false}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "relative px-2 xl:px-3 2xl:px-4 py-2 text-sm font-medium transition-all duration-200 rounded-xl",
                    isActive
                      ? "text-foreground bg-accent/10"
                      : "text-secondary hover:text-foreground hover:bg-surface-2"
                  )}
                >
                  {link.label}
                  {isActive && (
                    <motion.span
                      layoutId="nav-pill"
                      className="absolute inset-0 rounded-xl bg-accent/10 -z-10"
                      transition={{ type: "spring", stiffness: 400, damping: 30 }}
                    />
                  )}
                </Link>
              );
            })}
          </div>

          {/* Divider */}
          <div className="w-px h-6 bg-border mx-1" />

          {/* Search */}
          <form onSubmit={handleSearch} role="search" aria-label="Site search" className="relative min-w-0 w-40 xl:w-52">
            <input
              id="desktop-site-search"
              name="query"
              ref={inputRef}
              type="search"
              value={query}
              onChange={event => { setQuery(event.target.value); setSuggesting(event.target.id); }}
              onBlur={() => setSuggesting('')}
              placeholder="Search games..."
              aria-label="Search games"
              className="w-full h-9 pl-9 pr-3 text-sm rounded-xl bg-surface-2 border border-border text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/40 focus:bg-elevated transition-all"
            />
            {suggesting === "desktop-site-search" && query.trim().length >= 2 && (
              <SearchSuggestions key={query} inputId="desktop-site-search" query={query} close={() => { setSuggesting(''); setMobileSearchOpen(false); }} />
            )}
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-tertiary" />
          </form>

          {/* Profile / Auth + Theme toggle */}
          <div className="pr-2 flex items-center gap-2">
            {user ? (
              <div className="relative" ref={dropdownRef}>
                <button
                  id="desktop-profile-button"
                  ref={profileButtonRef}
                  type="button"
                  onClick={() => setProfileDropdownOpen(!profileDropdownOpen)}
                  onKeyDown={handleProfileButtonKeyDown}
                  className="flex h-10 w-36 items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-surface-2 transition-colors"
                  aria-haspopup="menu"
                  aria-controls="desktop-profile-menu"
                  aria-expanded={profileDropdownOpen}
                >
                  <UserAvatar src={user.avatar} displayName={user.displayName} size="sm" />
                  <span className="text-sm text-secondary max-w-[66px] truncate">{user.displayName}</span>
                  <ChevronDown className={cn("w-3.5 h-3.5 text-tertiary transition-transform duration-200", profileDropdownOpen && "rotate-180")} />
                </button>
                <AnimatePresence>
                  {profileDropdownOpen && (
                    <motion.div
                      id="desktop-profile-menu"
                      ref={profileMenuRef}
                      initial={reducedMotion ? false : { opacity: 0, y: -4, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={reducedMotion ? undefined : { opacity: 0, y: -4, scale: 0.95 }}
                      transition={{ duration: reducedMotion ? 0 : 0.15 }}
                      onKeyDown={handleProfileMenuKeyDown}
                      aria-labelledby="desktop-profile-button"
                      className="absolute right-0 top-full mt-2 w-56 rounded-xl bg-surface border border-border shadow-2xl overflow-hidden z-50"
                    >
                      <div className="px-4 py-3 border-b border-border flex items-center gap-3">
                        <UserAvatar src={user.avatar} displayName={user.displayName} size="md" />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-foreground truncate">{user.displayName}</p>
                          <p className="text-[11px] text-tertiary truncate">{user.email}</p>
                        </div>
                      </div>
                      <div className="py-1">
                        <Link
                          href={`/profile/${user.username}`}
                          prefetch={false}
                          onClick={closeDropdown}
                          className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                        >
                          <User className="w-4 h-4 opacity-60" />
                          Profile
                        </Link>
                        {canAccessAdmin && (
                          <Link
                            href="/admin"
                            prefetch={false}
                            onClick={closeDropdown}
                            className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                          >
                            <ShieldCheck className="w-4 h-4 opacity-60" />
                            Admin Dashboard
                          </Link>
                        )}
                        <Link
                          href="/library"
                          prefetch={false}
                          onClick={closeDropdown}
                          className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                        >
                          <BookOpen className="w-4 h-4 opacity-60" />
                          Library
                        </Link>
                        <Link
                          href="/settings"
                          prefetch={false}
                          onClick={closeDropdown}
                          className="flex items-center gap-3 px-4 py-2.5 text-sm text-secondary hover:text-foreground hover:bg-surface-2 transition-colors"
                        >
                          <Settings className="w-4 h-4 opacity-60" />
                          Settings
                        </Link>
                      </div>
                      <div className="border-t border-border">
                        <button
                          type="button"
                          onClick={(e) => handleSignOut(e.currentTarget)}
                          className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-danger hover:bg-danger/5 transition-colors"
                        >
                          <LogOut className="w-4 h-4 opacity-60" />
                          Sign Out
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ) : authLoading ? (
              <span aria-label="Loading profile" aria-busy="true" className="flex h-10 w-36 items-center gap-2 px-2.5">
                {preview ? <><UserAvatar src={preview.avatar} displayName={preview.displayName} size="sm" />
                  <span className="max-w-20 truncate text-sm text-secondary">{preview.displayName}</span></>
                  : <span className="size-7 rounded-full bg-surface-2" />}
              </span>
            ) : hasSession ? (
              <div className="flex items-center gap-3 text-sm">
                <Link href="/settings" prefetch={false} className="text-accent hover:underline">Account</Link>
                <button type="button" onClick={event => handleSignOut(event.currentTarget)}
                  className="min-h-11 text-foreground hover:underline">Sign Out</button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="px-3.5 py-1.5 rounded-xl text-sm font-medium bg-action text-action-foreground hover:bg-action-hover transition-colors"
              >
                Sign In
              </button>
            )}
            <ThemeToggle />
          </div>
        </nav>
      </header>

      {/* Auth Modal */}
      {authModalOpen && <AuthModal isOpen={authModalOpen} onClose={() => setAuthModalOpen(false)} />}

      {/* Sign Out Confirmation Dialog */}
      <AnimatePresence>
        {signOutConfirmOpen && (
          <>
            <motion.div
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reducedMotion ? undefined : { opacity: 0 }}
              className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-sm"
              onClick={() => { if (signOutState !== "pending") setSignOutConfirmOpen(false); }}
            />
            <motion.div
              ref={signOutDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="sign-out-dialog-title"
              aria-describedby="sign-out-dialog-description"
              onKeyDown={(e) => {
                if (e.key === "Escape" && signOutState !== "pending") setSignOutConfirmOpen(false);
                trapFocus(e, signOutDialogRef);
              }}
              initial={reducedMotion ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reducedMotion ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: reducedMotion ? 0 : 0.15 }}
              className="fixed z-[71] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[90vw] max-w-sm rounded-2xl bg-surface border border-border shadow-2xl p-6 space-y-4"
            >
              <div className="text-center space-y-2">
                <LogOut className="w-8 h-8 text-danger mx-auto" />
                <h3 id="sign-out-dialog-title" className="text-lg font-bold text-foreground">Sign Out?</h3>
                <p id="sign-out-dialog-description" className="text-sm text-secondary">Are you sure you want to sign out of your account?</p>
                {signOutState === "failed" && (
                  <p role="alert" className="text-sm text-foreground">
                    Sign-out failed. Your session may still be active. Try again before leaving this device.
                  </p>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  ref={signOutCancelButtonRef}
                  disabled={signOutState === "pending"}
                  type="button"
                  onClick={() => { if (signOutState !== "pending") setSignOutConfirmOpen(false); }}
                  className="flex-1 px-4 py-2.5 rounded-xl text-sm font-medium bg-surface-2 border border-border text-secondary hover:text-foreground hover:bg-elevated transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  aria-disabled={signOutState === "pending"}
                  onClick={confirmSignOut}
                  className="flex-1 px-4 py-2.5 rounded-xl text-sm font-medium bg-danger text-white hover:bg-danger/90 transition-colors"
                >
                  {signOutState === "pending" ? "Signing out…" : "Sign Out"}
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
