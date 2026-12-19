import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../server/database.js';
import { createReminderStore, reminderSchema, nextOccurrence } from '../src/reminders/model.js';
function setup(){const db=openDatabase(':memory:');db.exec(reminderSchema);const t=Date.UTC(2026,11,19,15);const store=createReminderStore({query:async(s,v=[])=>db.prepare(s).all(...v),run:async(s,v=[])=>db.prepare(s).run(...v),uuid:randomUUID,now:()=>t});return{db,store,t};}
test('simultaneous acknowledgment and edit preserve the last edit',async()=>{const{db,store,t}=setup();const r=await store.create({title:'Original',due_at:t-60000,alarm:true});await Promise.all([store.notified(r.id,r.due_at),store.update(r.id,{title:'Edited',due_at:t+3600000})]);const saved=await store.get(r.id);assert.equal(saved.title,'Edited');assert.equal(saved.due_at,t+3600000);assert.equal(saved.notified_at,null);db.close();});
test('repeated snooze of one fired occurrence is idempotent',async()=>{const{db,store,t}=setup();const r=await store.create({title:'Daily',due_at:t-60000,alarm:true,repeat:'daily'});await store.notified(r.id,r.due_at);const[a,b]=await Promise.all([store.snooze(r.id,10,r.due_at),store.snooze(r.id,10,r.due_at)]);assert.equal(a.id,b.id);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminders').get().n,2);db.close();});
test('snoozing a future reminder postpones instead of bringing it forward',async()=>{const{db,store,t}=setup();const r=await store.create({title:'Future',due_at:t+3600000});const s=await store.snooze(r.id,10,r.due_at);assert.equal(s.due_at,r.due_at+600000);db.close();});
test('weekly repetition returns to its original weekday after a snooze',()=>{const anchor=Date.UTC(2026,11,21,12);const snoozed=Date.UTC(2026,11,22,12);assert.equal(nextOccurrence(snoozed,'weekly','UTC',snoozed,anchor),Date.UTC(2026,11,28,12));});
