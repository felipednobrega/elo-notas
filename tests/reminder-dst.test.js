import test from 'node:test';
import assert from 'node:assert/strict';
import {nextOccurrence} from '../src/reminders/model.js';
test('daily recurrence crosses a missing DST wall time then returns to original time',()=>{
 const zone='America/New_York',anchor=Date.UTC(2027,2,13,7,30);
 const gap=nextOccurrence(anchor,'daily',zone,anchor,anchor);
 assert.equal(new Date(gap).toISOString(),'2027-03-14T07:30:00.000Z');
 const following=nextOccurrence(gap,'daily',zone,gap,anchor);
 assert.equal(new Date(following).toISOString(),'2027-03-15T06:30:00.000Z');
});
