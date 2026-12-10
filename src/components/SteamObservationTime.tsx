const observationDate = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

export default function SteamObservationTime({ observedAt, fallback = null }: {
  observedAt?: string;
  fallback?: string | null;
}) {
  const observed = Date.parse(observedAt ?? '');
  if (!Number.isFinite(observed)) return fallback;

  return <time dateTime={observedAt}>{observationDate.format(observed)} UTC</time>;
}
