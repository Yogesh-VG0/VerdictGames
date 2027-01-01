import {test,expect} from 'vitest';
import type { Game } from '@/lib/types';
import {distinctSimilar,tabFor} from './game-families';

test('family and recommendations are disjoint and series occupy at most two slots',()=>{
  const pool=['self','edition','one','two','three','four'].map((slug,i)=>({slug,title:slug,franchise:i===5?'second':'first'} as Game));
  expect(distinctSimilar('self',pool,[{id:1,slug:'edition',name:'Edition',kind:'Port',year:null,cover:null}]).map(g=>g.slug)).toEqual(['one','two','four']);
  expect(tabFor('Update')).toBe('DLC and expansions');
  expect(tabFor('Bundle')).toBe('Editions');
  expect(tabFor('Mod')).toBeNull();
  expect(tabFor('Companion App')).toBeNull();
  expect(tabFor('Port')).toBe('Editions');
  expect(tabFor('Expansion')).toBe('DLC and expansions');
  expect(tabFor('Standalone')).toBe('Series');
});
