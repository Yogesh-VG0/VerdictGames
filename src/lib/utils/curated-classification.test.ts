import { expect, it } from 'vitest';
import { curatedClassificationRow } from './curatedLists';
import { isPrimaryDiscoveryGame } from './discovery';
import type { GameRow } from '@/lib/supabase/types';

it.each([
  ['sonic-racing-crossworlds', 2486820, 1004514, 'Guest characters from other franchises appear via downloadable content.'],
  ['f1-25', 3059520, 1004192, 'The 2026 season set to be released as post-launch downloadable content.'],
] as const)('keeps DLC checks on other editions of %s', (slug, steam_app_id, rawg_id, description) => {
  const row = { slug, title: 'Racing', steam_app_id, rawg_id, description } as GameRow;
  expect(isPrimaryDiscoveryGame(curatedClassificationRow(row))).toBe(true);
  expect(row.description).toBe(description);
  for (const change of [{slug:'different'}, {steam_app_id: 1}, {rawg_id:null},
    {title:'Racing Season Pass'}, {description:description + ' This content requires the main game.'}]) {
    expect(isPrimaryDiscoveryGame(curatedClassificationRow({...row, ...change}))).toBe(false);
  }
});
