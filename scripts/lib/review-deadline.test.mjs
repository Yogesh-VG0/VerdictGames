import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deadlineStreak} from './review-deadline.mjs';
test('third consecutive distinct timeout fails, successful measurement resets',()=>{
 let previous;
 const read=(run,expired)=>{const streak=deadlineStreak(previous,expired,run);previous={run,streak};return streak;};
 assert.deepEqual([read('1',true),read('2',true),read('2',true),read('3',true),read('4',false),read('5',true)],[1,2,2,3,0,1]);
});
