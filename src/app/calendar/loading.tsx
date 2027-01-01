const bar = 'rounded-lg bg-surface-2 motion-safe:animate-pulse';

// Same heading, tabs and controls as the page, so nothing moves when it arrives.
export default function CalendarLoading() {
  return (
    <div role="status" className="mx-auto max-w-[1400px] px-4 pt-6 lg:px-6">
      <span className="sr-only">Loading release calendar</span>
      <p aria-hidden="true" className="text-3xl font-bold tracking-tight">Calendar</p>
      <p aria-hidden="true" className="mt-1 text-sm text-secondary">Game launches and showcases, together by date.</p>
      <div aria-hidden="true" className="vg-tabs">
        {['All', 'Game releases', 'Events'].map(label => <button key={label} type="button" tabIndex={-1} disabled>{label}</button>)}
      </div>
      <div className="mt-3 flex min-h-[72px] items-center justify-between sm:min-h-12"><div className={bar + ' h-4 w-40'} /></div>
      <div className={bar + ' mt-3 h-11 w-full'} />
      <div className={bar + ' mt-3 h-11 w-full'} />
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-border py-3 sm:gap-5">
          <div className={bar + ' h-[85px] w-16 shrink-0 sm:h-[107px] sm:w-20'} />
          <div className={bar + ' h-4 w-48'} />
        </div>
      ))}
    </div>
  );
}
