import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const{startReminderScheduler}=createRequire(import.meta.url)('../desktop/reminder-scheduler.cjs');
const drain=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
const response=value=>({ok:true,json:async()=>value});
test('desktop reminders limit each tick and acknowledge the exact occurrence',async()=>{
 let resolveDue,calls=[],delivered=[];const due=new Promise(r=>resolveDue=r);
 const scheduler=startReminderScheduler({origin:'http://local',intervalMs:3600000,deliver:async r=>delivered.push(r.id),fetcher:async(url,options)=>{calls.push({url,options});if(url.endsWith('/due'))return due;return response({});}});
 try{await scheduler.tick();assert.equal(calls.length,1,'in-flight poll must not overlap');resolveDue(response({reminders:Array.from({length:5},(_,i)=>({id:'id-'+i,due_at:100+i}))}));await drain();assert.deepEqual(delivered,['id-0','id-1','id-2']);const acks=calls.filter(x=>x.options?.method==='POST');assert.equal(acks.length,3);assert.deepEqual(acks.map(x=>JSON.parse(x.options.body).due_at),[100,101,102]);scheduler.stop();const before=calls.length;await scheduler.tick();assert.equal(calls.length,before);}finally{scheduler.stop();}
});
test('desktop stop prevents delivery after an outstanding query returns',async()=>{
 let resolveDue,delivered=0;const scheduler=startReminderScheduler({origin:'http://local',intervalMs:3600000,deliver:async()=>delivered++,fetcher:async()=>new Promise(r=>resolveDue=r)});scheduler.stop();resolveDue(response({reminders:[{id:'stopped',due_at:1}]}));await drain();assert.equal(delivered,0);
});
test('failed delivery is not acknowledged and can be retried on the next poll',async()=>{
 let fail=true,acks=0,errors=[];const scheduler=startReminderScheduler({origin:'http://local',intervalMs:3600000,deliver:async()=>{if(fail)throw Error('Delivery failed');},onError:e=>errors.push(e.message),fetcher:async(url)=>{if(url.endsWith('/due'))return response({reminders:[{id:'retry',due_at:42}]});acks++;return response({});}});
 try{await drain();assert.equal(acks,0);assert.deepEqual(errors,['Delivery failed']);fail=false;await scheduler.tick();assert.equal(acks,1);}finally{scheduler.stop();}
});

test('a failed reminder does not starve other due reminders in the same tick',async()=>{
 let delivered=[],acks=[],errors=[];
 const scheduler=startReminderScheduler({origin:'http://local',intervalMs:3600000,onError:e=>errors.push(e.message),deliver:async r=>{delivered.push(r.id);if(r.id==='bad')throw Error('One reminder unavailable');},fetcher:async(url,options)=>{if(url.endsWith('/due'))return response({reminders:[{id:'bad',due_at:1},{id:'good-1',due_at:2},{id:'good-2',due_at:3}]});acks.push(url);return response({});}});
 try{await drain();assert.deepEqual(delivered,['bad','good-1','good-2']);assert.equal(acks.length,2);assert.ok(acks.every(u=>!u.includes('/bad/')));assert.equal(errors.length,1);}finally{scheduler.stop();}
});
