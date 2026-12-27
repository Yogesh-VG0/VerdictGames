import { describe, expect, it } from 'vitest';
import type { Game } from '@/lib/types';
import { displaySteamReviewEvidence } from '@/lib/utils/scoring';
import { detailPlayerObservation, reconcileDetailObservations } from './game-detail-observations';

const now = Date.parse('2026-12-24T12:44:30Z');
const id = '7ccd3c11-2d98-482d-a313-09827119f2fc';
const game = (observedAt: number, total: number, positive: number, currentPlayers: number) => ({
  id, slug: 'age-of-empires-iii-definitive-edition', steamAppId: 933110,
  currentPlayers, playersUpdatedAt: new Date(observedAt).toISOString(),
  steamReviewCount: total, steamRatingLabel: 'Very Positive',
  steamReviewSummary: { appId: 933110, observedAt, total, positive, negative: total-positive,
    purchase: 'steam', scope: 'all-languages', label: 'Very Positive' },
} as Game);

describe('independent game page and API cache observations', () => {
  const rendered = game(1798116243315, 56013, 48167, 30);
  const api = game(1798059199517, 56008, 48163, 40);

  it('retains fresher purchaser and player observations while accepting other API fields', () => {
    const incoming = { ...api, reviewCount: 52729, description: 'updated', score: 81 };
    const detail = reconcileDetailObservations(rendered, incoming, now)!;
    expect(detail).toMatchObject({ ...rendered, reviewCount: 52729, description: 'updated', score: 81 });
    expect(displaySteamReviewEvidence(detail)?.count).toBe(56013);
    expect(incoming.steamReviewCount).toBe(56008);
    expect(reconcileDetailObservations(api, rendered, now)).toBe(rendered);
  });

  it('moves the two clocks independently, including a real decline or zero players', () => {
    const live = { ...api, playersUpdatedAt: new Date(now).toISOString(), currentPlayers: 0 };
    expect(reconcileDetailObservations(rendered, live, now)).toMatchObject({
      currentPlayers: 0, playersUpdatedAt: live.playersUpdatedAt, steamReviewSummary: rendered.steamReviewSummary,
    });
    const newer = game(now, 56000, 48160, 0);
    expect(reconcileDetailObservations(rendered, newer, now)).toBe(newer);
    expect(reconcileDetailObservations(newer, api, now)).toMatchObject(newer);
  });

  it('never revives missing games, crosses identities or carries data onto previews', () => {
    expect(reconcileDetailObservations(rendered, null, now)).toBeNull();
    for (const change of [{id:'other'}, {slug:'other'}, {isPreview:true}, {steamAppId:1}, {steamAppId:undefined}]) {
      const next = { ...api, ...change };
      expect(reconcileDetailObservations(rendered, next, now)).toBe(next);
    }
  });

  it('rejects expired, incompatible, corrupt and future prior evidence', () => {
    const prior = rendered.steamReviewSummary!;
    for (const change of [{observedAt:now+1}, {appId:1}, {positive:1}, {purchase:'all'}]) {
      const previous = { ...rendered, steamReviewSummary: { ...prior, ...change } } as Game;
      expect(reconcileDetailObservations(previous, api, now)?.steamReviewCount).toBe(56008);
    }
    expect(reconcileDetailObservations(rendered, api, now+86_400_000)?.steamReviewCount).toBe(56008);
    expect(reconcileDetailObservations(game(now+1, 10, 9, 1), api, now)).toBe(api);
  });
});

describe('activity received with public reviews', () => {
  const api = game(now - 2000, 10, 9, 17);
  const panel = game(now - 1000, 10, 9, 0);
  const document = { ...api, playersUpdatedAt: undefined, currentPlayers: undefined };
  it('accepts a measured zero and preserves a newer API result', () => {
    expect(detailPlayerObservation(document, panel, now)).toBe(panel);
    expect(detailPlayerObservation(api, panel, now)).toBe(panel);
    expect(detailPlayerObservation(panel, api, now)).toBe(panel);
    expect(detailPlayerObservation(document, undefined, now)).toBeUndefined();
  });
  it('refuses another listing, previews, future samples and invalid counts', () => {
    for (const patch of [{ id: 'other' }, { slug: 'other' }, { steamAppId: 1 },
      { playersUpdatedAt: 'invalid' }, { playersUpdatedAt: new Date(now + 1).toISOString() },
      { currentPlayers: -1 }, { currentPlayers: 1.1 }, { currentPlayers: 2147483648 }]) {
      expect(detailPlayerObservation(document, { ...panel, ...patch }, now)).toBeUndefined();
    }
    expect(detailPlayerObservation({ ...document, isPreview: true }, panel, now)).toBeUndefined();
  });
});
