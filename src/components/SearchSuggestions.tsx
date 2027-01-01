'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { suggestGames } from '@/lib/api';
import { openDynamicPage } from '@/lib/catalogue-navigation';
import type { BrowseCard } from '@/lib/ui/homepage-props';
import { GameSuggestion, exactTitlesFirst } from './GameSuggestion';

export default function SearchSuggestions({ inputId, query, results, close }: {
  inputId: string; query: string; results?: BrowseCard[]; close: () => void;
}) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState(-1);
  const term = query.trim();
  const listId = inputId + '-suggestions';
  useEffect(() => {
    if (results) return;
    const timer = setTimeout(() => setReady(true), 200);
    return () => clearTimeout(timer);
  }, [results]);
  const { data } = useQuery({
    queryKey: ['gameSuggestions', term],
    queryFn: ({ signal }) => suggestGames(term, signal), placeholderData: keepPreviousData,
    enabled: ready && !results && term.length > 1, staleTime: 300_000, retry: false, refetchOnWindowFocus: false,
  });
  // Browse already fetches on input. Reuse that response, preserving its order.
  const games = exactTitlesFirst(results ?? data ?? [], term).filter(game => !game.isPreview).slice(0, 6);

  function choose(game: BrowseCard) {
    close();
    openDynamicPage(router, '/game/' + game.slug);
  }

  useEffect(() => {
    const input = document.getElementById(inputId);
    if (!input) return;
    if (games.length) {
      input.setAttribute('aria-controls', listId);
      input.setAttribute('aria-autocomplete', 'list');
    }
    if (games[active]) {
      const id = listId + '-' + active;
      input.setAttribute('aria-activedescendant', id);
      document.getElementById(id)?.scrollIntoView({ block: 'nearest' });
    }
    function key(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (games.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const forward = event.key === 'ArrowDown';
        setActive(active < 0 ? (forward ? 0 : games.length - 1) : (active + (forward ? 1 : -1) + games.length) % games.length);
      } else if (event.key === 'Enter' && games[active]) {
        event.preventDefault();
        choose(games[active]);
      }
    }
    input.addEventListener('keydown', key);
    return () => {
      input.removeEventListener('keydown', key);
      for (const attribute of ['aria-controls', 'aria-autocomplete', 'aria-activedescendant']) input.removeAttribute(attribute);
    };
  });

  if (!games.length) return null;
  return (
    <ul role="listbox" id={listId} aria-label="Game suggestions"
      className="absolute inset-x-0 top-full z-50 mt-2 max-h-[45dvh] w-full overflow-auto overscroll-contain rounded-xl border border-border bg-elevated p-1 shadow-xl"
      onMouseDown={event => event.preventDefault()}>
      {games.map((game, index) => (
        <li key={game.id} role="option" id={listId + '-' + index} aria-selected={index === active}
          className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-surface-2 aria-selected:bg-accent/15"
          onClick={() => choose(game)}>
          <GameSuggestion game={game} />
        </li>
      ))}
    </ul>
  );
}
