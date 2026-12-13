import { describe, expect, it } from 'vitest';
import { mapGameRowAt } from '../db/mappers';
import type { GameRow } from '../supabase/types';
import { storeReleases, reconcileStoreRelease } from './store-release-history.mjs';
import { hasEarlyAccessSignal } from './release-status';

describe('reviewed store milestones', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  for (const item of storeReleases) {
    const row = { id:item.id, slug:item.slug, steam_app_id:item.app, rawg_id:item.rawg,
      release_date:item.previous ?? item.full ?? item.target ?? item.early,
      release_status:null, tags:['Early Access'], title:item.slug, genres:['Action'], platforms:['PC'],
      monetization:item.free ? 'Free' : 'Paid', is_free:Boolean(item.free), score:88, review_count:5000,
      verdict_label:'WORTH IT', is_provisional:false } as unknown as GameRow;
    it(item.slug + ' preserves identity and distinguishes launch history', () => {
      const current = reconcileStoreRelease(row);
      expect(current.id).toBe(item.id);
      expect(hasEarlyAccessSignal(current)).toBe(!item.full);
      expect(reconcileStoreRelease(current)).toEqual(current);
      for (const mismatch of [{slug:item.slug+'-deluxe'}, {steam_app_id:1}, {rawg_id:1}, {id:'unrelated'},
        {release_status:'cancelled'}, {release_status:'withdrawn'}, {release_date:'2029-01-01'}]) {
        const other = {...row,...mismatch};
        expect(reconcileStoreRelease(other)).toBe(other);
      }
      if (item.full) {
        const game = mapGameRowAt(row,now);
        expect(game).toMatchObject({id:item.id,releaseDate:item.full,releaseStatus:'released'});
        if (item.early) expect(game.originalEarlyAccessDay).toBe(item.early);
        if (item.free) expect(game.isFree).toBe(true);
      }
    });
  }
});
