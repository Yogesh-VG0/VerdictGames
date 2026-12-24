import { expect, it } from 'vitest';
import { studioAverage } from './display-score';

it('does not give a new studio a zero rating for pending games', () => {
  expect(studioAverage([{score:0, verdictLabel:'JUST RELEASED'}])).toBeNull();
  expect(studioAverage([])).toBeNull();
});
it('counts only games with visible scores in a studio average', () => {
  const rated = { score: 80, verdictLabel: 'GREAT' };
  expect(studioAverage([rated,{...rated,score:91},{...rated,isProvisional:true},
    ...['COMING SOON','NOT YET RATED','CANCELLED','JUST RELEASED'].map(verdictLabel=>({score:1,verdictLabel})),
    {...rated,score:0},{...rated,score:NaN}])).toBe(86);
});
