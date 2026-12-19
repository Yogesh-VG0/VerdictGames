import {describe,it,expect} from 'vitest';
import {hasEarlyAccessSignal,hasKnownFullRelease,isAnticipatedCatalogueRelease} from './release-status';

describe('current release status and historical tags',()=>{
  it.each(['released','full_release','Full Release'])('honors verified %s while retaining historical tags',release_status=>{
    const game={release_status,tags:['RPG','Early Access'],genres:['early-access']};
    expect(hasKnownFullRelease(game)).toBe(true);
    expect(hasEarlyAccessSignal(game)).toBe(false);
    expect(game.tags).toEqual(['RPG','Early Access']);
  });
  it('keeps unknown current status distinct from a verified full release',()=>{
    expect(hasKnownFullRelease({release_status:null,tags:['Early Access']})).toBe(false);
    expect(hasEarlyAccessSignal({release_status:null,tags:['Early Access']})).toBe(true);
    expect(hasEarlyAccessSignal({release_status:'early_access',tags:[]})).toBe(true);
    expect(hasEarlyAccessSignal({release_status:null,tags:[]})).toBe(false);
  });
  it('requires current lifecycle or future evidence for the catalogue upcoming fallback',()=>{
    const today='2026-12-19';
    const historical={release_date:'2018-12-13',tags:['Early Access']};
    expect(isAnticipatedCatalogueRelease(historical,today)).toBe(false);
    expect(isAnticipatedCatalogueRelease({...historical,release_status:'released'},today)).toBe(false);
    expect(isAnticipatedCatalogueRelease({...historical,release_status:'early_access'},today)).toBe(true);
    expect(isAnticipatedCatalogueRelease({release_date:'2027-05-01'},today)).toBe(true);
    expect(isAnticipatedCatalogueRelease({release_date:'2027-05-01',release_status:'cancelled'},today)).toBe(false);
  });
});
