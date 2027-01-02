// The production release landed partway through January 2 UTC.
// A missed scheduler slot must not permanently suppress the last day's evidence.
export const firstDay = Date.UTC(2027, 0, 3)
export const dayMs = 86400000
export const lastDay = firstDay + 6 * dayMs

export function reportDue(at, prior) {
  return at >= lastDay + dayMs + 2 * 3600000 &&
    at < lastDay + 4 * dayMs && prior?.through !== '2027-01-09'
}

export function discoveryUnconfirmed(sample) {
  return !Number.isFinite(sample?.discovery) || sample.discovery < 0 || sample.discovery > 24
}