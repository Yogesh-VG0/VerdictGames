'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSearchSeoCopy, parseSearchPageState } from '@/lib/search';
import { useAuth } from '@/hooks/useAuth';
import SearchClientPage from './SearchClientPage';
import ExploreClientPage from './ExploreClientPage';
import ListDetailClientPage from './ListDetailClientPage';

type View = 'search' | 'genre' | 'owned';

function OwnedResults({ slug }: { slug: string }) {
  const {user,loading,hasSession,sessionId,refreshUser}=useAuth();
  const [owner,setOwner]=useState<string>();
  if (sessionId && !owner) setOwner(sessionId);
  if (loading || (user && !owner)) return <p role="status">Loading your list...</p>;
  if (!user && hasSession && sessionId===owner) {
    return <div className="min-h-[60vh] px-4 py-12 text-center">
      <p role="status">Your account could not be verified. Wait a moment and try again.</p>
      <button type="button" className="min-h-11 underline underline-offset-4"
        onClick={() => void refreshUser()}>Retry account verification</button>
    </div>;
  }
  if (!owner || user?.id!==owner) return <p role="status">List not found</p>;
  return <ListDetailClientPage privateOwner={owner} slug={slug}/>;
}

const subscribe = () => () => {};
const browser = () => true;
const server = () => false;

// The offline build never sees the browser URL, session, or game results.
export default function DeferredResults({view}:{view:View}) {
  const mounted = useSyncExternalStore(subscribe, browser, server);
  if (!mounted) return <div data-offline-view={view} className="mx-auto min-h-[60vh] max-w-[1400px] px-4 py-8">
    <h1 className="text-2xl font-bold">{{search:'Browse Games',genre:'Explore Games',owned:'Private List'}[view]}</h1>
    <p role="status" aria-busy="true">Loading games...</p>
  </div>;
  return <ActiveResults view={view}/>;
}

function ActiveResults({view}:{view:View}) {
  const [url] = useState(() => new URL(window.location.href));
  useEffect(() => {
    if (view === 'search') document.title = getSearchSeoCopy(parseSearchPageState(url.searchParams)).title+' | Verdict Games';
  }, [view,url]);
  if (view==='owned') return <OwnedResults slug={url.pathname.split('/').pop()!}/>;
  if (view==='genre') return <ExploreClientPage/>;
  return <SearchClientPage filterYear={new Date().getUTCFullYear()} initialState={parseSearchPageState(url.searchParams)} initialGamesData={null}/>;
}
