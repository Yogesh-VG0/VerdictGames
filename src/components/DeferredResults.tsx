'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSearchSeoCopy, parseSearchPageState } from '@/lib/search';
import { useAuth } from '@/hooks/useAuth';
import SearchClientPage from './SearchClientPage';
import ExploreClientPage from './ExploreClientPage';
import ListDetailClientPage from './ListDetailClientPage';

type View = 'search' | 'genre' | 'owned';

function OwnedResults({ slug }: { slug: string }) {
  const {user,loading}=useAuth();
  const [owner,setOwner]=useState<string>();
  if (!loading && user && !owner) setOwner(user.id);
  if (loading || (user && !owner)) return <p role="status">Loading your list?</p>;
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
    <p role="status" aria-busy="true">Loading games?</p>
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
  return <SearchClientPage initialState={parseSearchPageState(url.searchParams)} initialGamesData={null}/>;
}
