import { afterEach, expect, it, vi } from 'vitest';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { GAME_BUILD_COLUMNS } from './document-contract';

const fixtures = vi.hoisted(() => ({
  open: vi.fn(), manifest: vi.fn(() => Buffer.from('offline')),
}));
vi.mock('../../../scripts/lib/document-pack.mjs', () => ({ openDocuments: fixtures.open }));
vi.mock('node:fs', async original => ({
  ...await original<typeof import('node:fs')>(), readFileSync: fixtures.manifest,
}));
const load = async (phase: string, fingerprint?: string) => {
  vi.stubEnv('NEXT_PHASE', phase);
  vi.stubEnv('VERDICT_BUILD_GAME_FINGERPRINT', fingerprint);
  return import('./game-build-input');
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it.each([['phase-production-server', 'a'.repeat(64)], [PHASE_PRODUCTION_BUILD, undefined],
  ['phase-development-server', 'bad']])('ignores inputs without explicit build activation in %s', async (phase, key) => {
  const mod = await load(phase!, key);
  expect(await mod.gameBuildParams()).toEqual([]);
  expect(await mod.gameBuildRecord('one')).toBeUndefined();
  expect(fixtures.manifest).not.toHaveBeenCalled();
  expect(fixtures.open).not.toHaveBeenCalled();
});

it('rejects an invalid fingerprint before reading files', async () => {
  const mod = await load(PHASE_PRODUCTION_BUILD, 'invalid');
  await expect(mod.gameBuildParams()).rejects.toThrow('fingerprint');
  expect(fixtures.manifest).not.toHaveBeenCalled();
});

it('shares a checked manifest and rejects identity, safety and field drift without fallback', async () => {
  const sample = { ...Object.fromEntries(GAME_BUILD_COLUMNS.map(k => [k, null])),
    slug:'one', id:'1', title:'One', has_player_sample:false, is_adult:false };
  const read = vi.fn().mockResolvedValueOnce(sample);
  fixtures.open.mockResolvedValueOnce({ slugs:['one'], read });
  const mod = await load(PHASE_PRODUCTION_BUILD, 'a'.repeat(64));
  expect(await mod.gameBuildParams()).toEqual([{ slug:'one' }]);
  const { has_player_sample, ...fields } = sample;
  const record = { ...fields, current_players:null, players_updated_at:null, peak_players_24h:null, momentum:null };
  expect(await mod.gameBuildRecord('one')).toEqual({record,hasPlayerSample:has_player_sample});
  read.mockResolvedValueOnce({...sample,steam_app_id:12,has_player_sample:true});
  expect(await mod.gameBuildRecord('one')).toEqual({record:{...record,steam_app_id:12},hasPlayerSample:true});
  for (const drift of [{is_adult:true},{is_adult:null},{slug:'other'},{title:''},
    {steam_app_id:933110},{private_note:'exclude'},{current_players:42},{has_player_sample:1},{has_player_sample:true}]) {
    read.mockResolvedValueOnce({...sample,...drift});
    await expect(mod.gameBuildRecord('one')).rejects.toThrow('Unqualified');
  }
  read.mockRejectedValueOnce(Error('Missing'));
  await expect(mod.gameBuildRecord('one')).rejects.toThrow('Missing');
  expect(fixtures.open).toHaveBeenCalledTimes(1);
});
