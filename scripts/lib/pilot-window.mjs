// Both sides validate their own copy. Only the old pilot.invalid fixtures
// omit the short window. The capture time always bounds the approval.
export function pilotInterval(capturedAt, window) {
  const latest = capturedAt + 6 * 60 * 60 * 1000;
  if (!Number.isSafeInteger(capturedAt) || !Number.isSafeInteger(latest))
    throw Error('Invalid snapshot time');
  if (window === undefined) return { startsAt: capturedAt, endsAt: latest };
  const { startsAt, endsAt } = window;
  if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) ||
      startsAt < capturedAt || startsAt >= endsAt || endsAt > latest ||
      endsAt - startsAt > 15 * 60 * 1000)
    throw Error('Invalid pilot window');
  return { startsAt, endsAt };
}
