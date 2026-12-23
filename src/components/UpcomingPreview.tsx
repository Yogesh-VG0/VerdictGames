'use client';

import { useState } from 'react';
import type { RawgListGameItem } from '@/lib/api';

export default function UpcomingPreview({ game, timing }: { game: RawgListGameItem; timing: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" aria-label={`Preview ${game.name}`}
      onClick={() => setOpen(true)}
      className="absolute inset-0 z-10 cursor-pointer rounded-2xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
      <span className="absolute right-2 top-2 rounded-lg bg-black/80 px-2 py-1 text-xs font-semibold text-white">Preview</span>
    </button>
    {open && <dialog ref={node => { if (node && !node.open) node.showModal(); }}
      aria-label={game.name} onClose={() => setOpen(false)}
      className="m-auto max-h-[85dvh] w-[min(92vw,28rem)] overflow-auto overscroll-contain rounded-2xl border border-border bg-surface p-5 text-foreground shadow-xl backdrop:bg-black/60">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 break-words text-xl font-bold">{game.name}</h3>
        <form method="dialog"><button className="min-h-11 rounded-xl border border-border px-3 text-sm font-semibold hover:text-accent focus-visible:outline-accent">Close</button></form>
      </div>
      <p className="mt-2 text-sm font-semibold text-accent">{timing}</p>
      <dl className="mt-4 space-y-3 text-sm">
        {game.platforms.length > 0 && <div><dt className="text-secondary">Platforms</dt><dd>{game.platforms.join(', ')}</dd></div>}
        {game.genres.length > 0 && <div><dt className="text-secondary">Genres</dt><dd>{game.genres.join(', ')}</dd></div>}
        {game.added > 0 && <div><dt className="text-secondary">RAWG library additions</dt><dd>{game.added.toLocaleString('en-US')}</dd></div>}
        {game.toplay > 0 && <div><dt className="text-secondary">RAWG want to play</dt><dd>{game.toplay.toLocaleString('en-US')}</dd></div>}
      </dl>
      <p className="mt-5 border-t border-border pt-3 text-sm text-secondary">A full game page is pending catalogue verification.</p>
    </dialog>}
  </>;
}
