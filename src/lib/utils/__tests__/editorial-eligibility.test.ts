import { describe, expect, it } from 'vitest';
import { compareEditorialGames, annualReleaseTiming, editorialExclusion, selectEditorialIds, withVerifiedEditorialModes } from '../editorial-eligibility.mjs';

const today = '2026-11-20';
const base = {
  title: 'Editorial Fixture', cover_image: 'https://images.igdb.com/cover.webp', release_date: '2024-06-15',
  release_status: 'released', score: 91, review_count: 130, confidence: 0.7, critic_score: 85,
  critic_source_count: 1, hltb_main: 14, genres: ['Adventure'], tags: [],
};

describe('system collection eligibility', () => {
  it.each([
    ['best-single-player-rpgs', ['RPG'], ['Singleplayer', 'JRPG']],
    ['best-co-op-games', ['Adventure'], ['Local Co-Op']],
    ['best-horror-games', ['Adventure'], ['Psychological Horror']],
    ['best-strategy-builder-games', ['Simulation'], ['City Builder']],
    ['best-story-driven-adventures', ['Adventure'], ['Story Rich']],
    ['best-indie-under-20-hours', ['Indie'], ['Singleplayer']],
    ['best-competitive-multiplayer', ['Shooter'], ['PvP', 'Multiplayer']],
    ['best-deckbuilders-turn-based', ['Strategy'], ['Card Game']],
    ['hidden-gems-since-2024', ['Indie'], []],
    ['sci-fi-epics', ['Adventure'], ['Sci-fi', 'Story Rich']],
    ['best-platformers', ['Platformer'], []],
    ['best-roguelikes-roguelites', ['Action'], ['Roguelite']],
    ['critically-acclaimed-2024', ['Action'], []],
    ['best-multiplayer-experiences', ['Shooter'], ['Multiplayer']],
    ['survival-horror-essentials', ['Adventure'], ['Survival Horror']],
    ['best-strategy-games', ['Strategy'], ['4X']],
    ['top-open-world-adventures', ['Adventure'], ['Open World']],
    ['essential-metroidvanias', ['Action'], ['Metroidvania', 'Exploration']],
    ['hidden-indie-gems', ['Indie'], []],
    ['cozy-games-to-unwind', ['Simulation'], ['Cozy']],
    ['best-action-rpgs', ['Action', 'RPG'], ['Action RPG']],
  ])('applies dated evidence and eligibility to %s', (slug, genres, tags) => {
    const game = { ...base, genres, tags, review_count: slug.startsWith('hidden-') ? 130 : 1300 };
    expect(editorialExclusion(slug, game, today)).toBeNull();
    expect(editorialExclusion(slug, { ...game, release_date: new Date(game.release_date) }, today)).toBeNull();
    expect(editorialExclusion(slug, { ...game, release_status: 'cancelled' }, today)).toBe('full release required');
    expect(editorialExclusion(slug, { ...game, review_count: 1 }, today)).toBe('insufficient review evidence');
  });

  it('requires a dated, explicitly unreleased base game in the annual collection', () => {
    const game = { ...base, rawg_id: 12, release_status: 'upcoming', release_date: '2026-12-04' };
    const reason = (overrides = {}) => editorialExclusion('most-wanted-2026', { ...game, ...overrides }, today);
    expect(reason()).toBeNull();
    expect(reason({ release_date: new Date(game.release_date) })).toBeNull();
    for (const overrides of [{ title: 'The Beatbox Soundpad' }, { release_date: '2022-01-01' },
      { release_date: '2026-12-31' }, { release_date: '2027-01-15' }, { release_status: 'released' },
      { release_status: 'cancelled' }, { release_status: 'early_access' }, { release_status: null }]) {
      expect(reason(overrides)).toBeTruthy();
    }
  });

  it('uses identity-matched year windows and admits a confirmed boundary day', () => {
    const game = { ...base, rawg_id: 12, igdb_id: 42, release_status: 'upcoming', release_date: '2027-12-31' };
    const date = Date.parse('2027-12-31T00:00:00Z') / 1000;
    const evidence = (format: string, id = 42) => ({ id, release_dates: [{ date, date_format: { format } }] });
    const year = annualReleaseTiming(game, evidence('YYYY'), game.release_date);
    const day = annualReleaseTiming(game, evidence('YYYYMMMMDD'), game.release_date);
    expect(year).toEqual({ precision: 'year', value: '2027' });
    expect(day).toEqual({ precision: 'day', value: '2027-12-31' });
    expect(annualReleaseTiming(game, evidence('YYYY', 99), game.release_date)).toBeUndefined();
    expect(editorialExclusion('most-wanted-2027', { ...game, releaseTiming: year }, today)).toBeNull();
    expect(editorialExclusion('most-wanted-2027', { ...game, releaseTiming: day }, today)).toBeNull();
    expect(editorialExclusion('most-wanted-2026', { ...game, releaseTiming: year }, today)).toBeTruthy();
  });

  it.each([
    [588650, 'Dead Cells', '2018-08-07'],
    [646570, 'Slay the Spire', '2019-01-22'],
    [1794680, 'Vampire Survivors', '2022-10-20'],
  ])('uses a verified 1.0 launch only for the matched legacy row (%s)', (steam_app_id, title, date) => {
    const row = { ...base, title, steam_app_id, release_date: date, release_status: null, tags: ['Early Access', 'Roguelite'] };
    const reason = (overrides = {}) => editorialExclusion('best-roguelikes-roguelites', { ...row, ...overrides }, today);
    expect(reason()).toBeNull();
    for (const overrides of [{ steam_app_id: 99 }, { title: 'Other Game' }, { release_date: '2020-01-01' },
      { is_provisional: true }, { verdict_label: 'COMING SOON' }, { release_status: 'early_access' },
      { release_status: 'coming_soon' }, { release_status: 'cancelled' }]) {
      expect(reason(overrides)).toBe('full release required');
    }
    expect(reason({ tags: ['Early Access'] })).toBe('insufficient genre, mode or playtime evidence');
  });

  it('rejects broad labels and unknown playtime and does not pad a short list', () => {
    expect(editorialExclusion('best-horror-games', { ...base, genres: ['Puzzle', 'Horror'] }, today)).toBeTruthy();
    expect(editorialExclusion('best-strategy-games', { ...base, genres: ['Strategy', 'Puzzle'] }, today)).toBeTruthy();
    expect(editorialExclusion('best-co-op-games', { ...base, tags: ['Multiplayer'] }, today)).toBeTruthy();
    expect(editorialExclusion('best-indie-under-20-hours', { ...base, genres: ['Indie'], tags: ['Singleplayer'], hltb_main: null }, today)).toBeTruthy();
    expect(editorialExclusion('best-action-rpgs', { ...base, genres: ['RPG', 'Action'], tags: ['Roguelike'] }, today)).toBeTruthy();
    expect(selectEditorialIds(['overlap', 'fresh', 'overlap'], new Map([['overlap', 5]]))).toEqual(['fresh', 'overlap']);
    expect(withVerifiedEditorialModes(['Local Co-Op'], [{ name: 'Multiplayer' }, { name: 'Unknown' }])).toEqual(['Local Co-Op', 'Multiplayer']);
  });

  it('keeps Dishonored out of open-world adventures when tagged for its open-ended missions', () => {
    const game = { ...base, title: 'Dishonored', slug: 'dishonored', tags: ['Open World', 'Story Rich'] };
    expect(editorialExclusion('top-open-world-adventures', game, today)).toBe('reviewed thematic mismatch');
    expect(editorialExclusion('best-story-driven-adventures', { ...game, tags: ['Story Rich'], review_count: 1300 }, today)).toBeNull();
  });

  it('keeps theme strays out of the merged collections', () => {
    const game = { ...base, review_count: 90_000 };
    const reason = (slug: string, genres: string[], tags: string[]) => editorialExclusion(slug, { ...game, genres, tags }, today);
    expect(reason('best-horror-games', ['Shooter'], ['Horror', 'Gore', 'Dark'])).toBeTruthy();
    expect(reason('best-horror-games', ['Action', 'RPG'], ['Psychological Horror'])).toBeTruthy();
    expect(reason('best-co-op-games', ['Action'], ['Online Co-Op', 'Open World'])).toBeTruthy();
    expect(reason('best-strategy-games', ['Strategy', 'RPG'], ['Turn-Based Strategy'])).toBeTruthy();
    expect(reason('best-platformers', ['Platformer'], ['Open World'])).toBeTruthy();
  });

  it('lets a core pick settle the theme and a stale Early Access tag, but never quality or visibility', () => {
    const hades = { ...base, slug: 'hades', title: 'Hades', release_status: null, tags: ['Early Access'], review_count: 300_000, score: 97 };
    const reason = (row = {}) => editorialExclusion('best-roguelikes-roguelites', { ...hades, ...row }, today);
    expect(reason()).toBeNull();
    expect(reason({ slug: 'another-game' })).toBe('full release required');
    for (const row of [{ release_status: 'early_access' }, { release_status: 'cancelled' }, { release_date: '2027-05-01' },
      { score: 60 }, { review_count: 3 }, { cover_image: null }]) expect(reason(row)).toBeTruthy();
  });

  it('weighs how many people rated a game before its raw score', () => {
    const game = (id: string, score: number, review_count: number) => ({ id, slug: id, score, review_count, steam_app_id: 1 });
    const order = (slug: string) => [game('small', 98, 400), game('huge', 95, 500_000), game('mid', 96, 30_000)]
      .sort((a, b) => compareEditorialGames(slug, a, b)).map(row => row.id);
    expect(order('sci-fi-epics')).toEqual(['huge', 'mid', 'small']);
  });
});

it('requires full year, review and critic evidence for the 2026 edition', () => {
  const release = {...base,release_date:'2026-02-18'};
  const check = (row: typeof base) => editorialExclusion('critics-and-players-2026',row,today);
  expect(check(release)).toBeNull();
  for(const row of [base,{...release,critic_score:79},{...release,review_count:99},
    {...release,critic_source_count:0},{...release,release_status:'early access'}]) expect(check(row)).toBeTruthy();
  for (const slug of ['half-life-2-episode-two', 'impostor-factory']) {
    const candidate = {...base, slug, genres:['Puzzle','Adventure']};
    expect(editorialExclusion('puzzle-adventures', candidate, today)).toBe('reviewed thematic mismatch');
    expect(editorialExclusion('community-picks', candidate, today)).toBeNull();
  }
  expect(editorialExclusion('puzzle-adventures',base,today)).toBeTruthy();
  expect(editorialExclusion('puzzle-adventures',{...base,genres:['Puzzle','Adventure']},today)).toBeNull();
});

it('prefers varied reviewed puzzles without overriding quality or changing unrelated lists', () => {
  const pick = {...base, id:'a', slug:'cocoon', genres:['Adventure','Puzzle']};
  const other = {...pick, id:'b', slug:'other', score:99};
  expect(compareEditorialGames('puzzle-adventures', pick, other)).toBeLessThan(0);
  expect(compareEditorialGames('community-picks', pick, other)).toBeGreaterThan(0);
  expect(editorialExclusion('puzzle-adventures', {...pick, score:50}, today)).toBeTruthy();
});
